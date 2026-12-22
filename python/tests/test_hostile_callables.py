"""svl-l6f: deciding how to record a call runs no student code.

Every program prints from each hook a careless or delegating class might define. Plain and
instrumented runs must print the same trace and raise the same error, with no diagnostics.
"""

from __future__ import annotations

import contextlib
import io
import re
from typing import Any

import pytest

from machines import runtime
from machines.recorder import Recorder

HEAD = """\
import functools
import numpy as np

def say(*a):
    print(*a)

class Noisy:
    def __getattr__(self, name):
        say("getattr", name)
        raise AttributeError(name)
"""

# A property that prints, then raises `{exc}` (or returns a string).
PROP = """
def prop(what, exc=None):
    def get(self):
        say("property", what)
        if exc is not None:
            raise exc(what)
        return "fake"
    return property(get)
"""


def student_class(body: str, *, meta: str = "", bases: str = "") -> str:
    args = ", ".join(a for a in (bases, f"metaclass={meta}" if meta else "") if a)
    return f"class C({args}):\n{body}\n    def __call__(self, x=0):\n        return x\n"


# The hostile object is called, passed as an argument, bound to a second name, stored in a list,
# and put where a library calls it.
USE = """
c = C()
print(c(1))
d = c
items = [c, c]
print(len(list(map(c, [1, 2]))))
print(np.vectorize(c)(np.arange(3)))
def takes(f, *a, **k):
    return f
e = takes(c, c, key=c)
"""

PROGRAMS: dict[str, str] = {
    "getattr": student_class("    pass", bases="Noisy"),
    "getattribute": student_class(
        "    def __getattribute__(self, name):\n"
        "        say('getattribute', name)\n"
        "        return object.__getattribute__(self, name)"
    ),
    "class_property": student_class("    __class__ = prop('__class__')"),
    "class_property_raises": student_class("    __class__ = prop('__class__', RuntimeError)"),
    "dict_property": student_class("    __dict__ = prop('__dict__')"),
    "hash_eq": student_class(
        "    def __hash__(self):\n        say('hash')\n        return 1\n"
        "    def __eq__(self, o):\n        say('eq')\n        return self is o\n"
        "    def __len__(self):\n        say('len')\n        return 1\n"
        "    def __bool__(self):\n        say('bool')\n        return True"
    ),
    "slots": student_class("    __slots__ = ()"),
    "slots_hooks": student_class(
        "    __slots__ = ('a',)\n"
        "    def __init__(self):\n        self.a = 1\n"
        "    def __len__(self):\n        say('len')\n        return 1\n"
        "    def __sizeof__(self):\n        say('sizeof')\n        return 1\n"
        "    def __getattribute__(self, name):\n"
        "        say('getattribute', name)\n"
        "        return object.__getattribute__(self, name)"
    ),
}
for _attr in ("__module__", "__name__", "__qualname__", "__wrapped__", "__code__"):
    for _exc in ("None", "RuntimeError", "KeyboardInterrupt"):
        PROGRAMS[f"{_attr}_{_exc}"] = student_class(f"    {_attr} = prop('{_attr}', {_exc})")
for _attr in ("__name__", "__qualname__", "__module__", "__mro__", "__dict__"):
    for _exc in ("None", "RuntimeError"):
        PROGRAMS[f"meta_{_attr}_{_exc}"] = (
            f"class M(type):\n    {_attr} = prop('meta {_attr}', {_exc})\n"
            + student_class("    pass", meta="M")
        )
for _name, _body in {
    "getattribute": (
        "    def __getattribute__(cls, name):\n"
        "        say('meta getattribute', name)\n"
        "        return type.__getattribute__(cls, name)"
    ),
    "getattr": (
        "    def __getattr__(cls, name):\n"
        "        say('meta getattr', name)\n"
        "        raise AttributeError(name)"
    ),
    "hash_eq": (
        "    def __hash__(cls):\n        say('meta hash')\n        return 1\n"
        "    def __eq__(cls, o):\n        say('meta eq')\n        return cls is o"
    ),
    "instancecheck": (
        "    def __instancecheck__(cls, o):\n        say('instancecheck')\n        return False\n"
        "    def __subclasscheck__(cls, o):\n        say('subclasscheck')\n        return False"
    ),
}.items():
    PROGRAMS[f"meta_{_name}"] = f"class M(type):\n{_body}\n" + student_class("    pass", meta="M")
    # the class itself is what is called: a constructor event
    PROGRAMS[f"meta_{_name}_constructor"] = (
        f"class M(type):\n{_body}\nclass K(metaclass=M):\n    def __init__(self, a=0):\n"
        "        self.a = a\n    def get(self):\n        return self.a\n"
        "k = K(1)\nprint(k.get(), K.get(k))\nl = [K, k]\n"
        "class C:\n    def __call__(self, x=0):\n        return x\n"
    )

# Callables that are recorded (student functions underneath, or a drawn library).
PROGRAMS["wraps_instance"] = """
def inner(x, y=2):
    return x

class Deco(Noisy):
    def __init__(self, f):
        functools.update_wrapper(self, f)
        self.f = f
    def __call__(self, *a):
        return self.f(*a)

class C:
    def __call__(self, x=0):
        return x

g = Deco(inner)
h = Deco(np.abs)
print(g(1), h(-1))
"""
PROGRAMS["wraps_hostile"] = """
class Target(Noisy):
    def __call__(self, x):
        return x

def outer(x):
    return x

outer.__wrapped__ = Target()
print(outer(1))

class Sig(Noisy):
    def __call__(self, x):
        return x

w = functools.wraps(Sig())(lambda x: x)
print(w(1))
v = functools.lru_cache(Target())
print(v(2))

class C:
    def __call__(self, x=0):
        return x
"""
PROGRAMS["partial"] = """
class Target(Noisy):
    def __call__(self, x, y=0):
        return x

p = functools.partial(Target(), 1)
print(p())
q = functools.wraps(p)(lambda: p())
print(q())
r = functools.partial(np.add, 1)
print(r(2))

class C:
    def __call__(self, x=0):
        return x
"""
PROGRAMS["mock"] = """
from unittest import mock

m = mock.Mock(return_value=3)
s = mock.Mock(spec=np.ndarray, return_value=4)
f = mock.MagicMock(spec=len, return_value=5)
print(m(1), s(2), f(3))
a = [m, s]
n = m
print(m.method(s), np.size([m]))
print(m.mock_calls)
print(s.mock_calls)
print(f.mock_calls)

class C:
    def __call__(self, x=0):
        return x
"""
PROGRAMS["bound_to_hostile"] = """
import types

class Fn(Noisy):
    def __call__(self, obj, x):
        return x

class Owner:
    pass

o = Owner()
o.m = types.MethodType(Fn(), o)
print(o.m(1))

class C:
    def __call__(self, x=0):
        return x
"""
PROGRAMS["module_getattr"] = """
import types

mod = types.ModuleType("fake")
mod.__getattr__ = lambda name: say("module getattr", name)

def takes(x):
    return 1

print(takes(mod))

class C:
    def __call__(self, x=0):
        return x
"""
PROGRAMS["tuple_subclass_result"] = """
class Pair(tuple):
    def __iter__(self):
        say("iter")
        return tuple.__iter__(self)
    def __len__(self):
        say("len")
        return 2

def pair():
    return Pair((1, 2))

a, b = pair()

class C:
    def __call__(self, x=0):
        return x
"""


# annotations are lazy (3.14): reading a signature must not evaluate them
PROGRAMS["annotations"] = """
def f(x: say("annotation x") = 1) -> say("annotation return"):
    return x

class K:
    def __init__(self, a: say("annotation a") = 0):
        self.a = a

def undefined(x: Nothing):
    return x

print(f(2), K(3).a, undefined(4))

class C:
    def __call__(self, x=0):
        return x
"""
PROGRAMS["signature_properties"] = """
class M(type):
    __signature__ = prop("meta __signature__")

class K(metaclass=M):
    pass

class J:
    __signature__ = prop("__signature__")
    __text_signature__ = prop("__text_signature__")

def f(x):
    return x

f.__signature__ = Noisy()
print(type(K()).__name__, type(J()).__name__, f(1))

class C:
    def __call__(self, x=0):
        return x
"""
# the plan cache must not delay a callable's `__del__`
PROGRAMS["lifetime"] = """
class Slotted:
    __slots__ = ()
    def __call__(self):
        return 1
    def __del__(self):
        say("del slotted")

class Loose(Slotted):
    def __del__(self):
        say("del loose")

# made and called without ever being a value of the program (those are kept alive by design)
for i in range(3):
    object.__new__(Slotted)()
    object.__new__(Loose)()
    say("after", i)

class C:
    def __call__(self, x=0):
        return x
"""


def source(name: str) -> str:
    return HEAD + PROP + PROGRAMS[name] + USE


def plain(src: str) -> tuple[str, str | None]:
    buf = io.StringIO()
    err = None
    with contextlib.redirect_stdout(buf):
        try:
            exec(compile(src, "<student>", "exec"), {"__name__": "__main__"})
        except BaseException as e:  # noqa: BLE001
            err = type(e).__name__
    return buf.getvalue(), err


def instrumented(src: str, config: dict[str, Any]) -> tuple[str, str | None, list[str]]:
    msgs: list[dict[str, Any]] = []
    runtime.run(src, config, msgs.append)
    done = msgs[-1]
    batches = [m for m in msgs if m["type"] == "batch"]
    out = "".join(o["text"] for m in batches for o in m["output"] if o["stream"] == "stdout")
    err = done["error"]["type"] if done["error"] else None
    if done["status"] == "stopped":
        err = "KeyboardInterrupt"  # a stop: the status says it, not an error
    return out, err, [d for m in batches for d in m["diagnostics"]]


def stable(out: str) -> str:
    """Without the addresses a Mock's repr carries."""
    return re.sub(r"id='\d+'", "id", out)


@pytest.mark.parametrize("config", [{}, {"draw_builtins": True, "draw_container_methods": True}])
@pytest.mark.parametrize("name", list(PROGRAMS))
def test_recording_runs_no_student_code(name: str, config: dict[str, Any]) -> None:
    if name == "lifetime" and config:
        pytest.skip("`object.__new__` is drawn then, and its result is kept alive by design")
    out, err = plain(source(name))
    got_out, got_err, diagnostics = instrumented(source(name), config)
    assert (stable(got_out), got_err) == (stable(out), err)
    assert diagnostics == []


def test_library_callables_keep_their_names_and_parameter_labels() -> None:
    import numpy as np
    import pandas as pd
    import scipy.linalg.blas
    from sklearn.linear_model import LogisticRegression
    from sklearn.svm import SVC

    rec = Recorder([], {"draw_modules": ["numpy", "pandas", "sklearn", "builtins"]})

    def plan(fn: Any) -> tuple[str, str | None, list[str] | None]:
        p = rec._plan(fn)
        assert p is not None
        params = rec._params(p, fn)
        return p.name, p.module, None if params is None else [n for n, _ in params]

    x, y = np.arange(12.0).reshape(6, 2), np.array([0, 1] * 3)
    svc = SVC(probability=True).fit(x, y)
    assert plan(svc.predict_proba) == (
        "SVC.predict_proba",
        "sklearn.svm._classes",
        ["X"],
    )  # available_if
    assert plan(LogisticRegression)[:2] == ("LogisticRegression", "sklearn.linear_model._logistic")
    assert plan(np.concatenate)[:2] == ("concatenate", "numpy")  # array-function dispatch
    assert plan(np.add)[:2] == ("add", "numpy")
    assert plan(pd.Series(["a"]).str.upper)[0] == "StringMethods.upper"  # an accessor
    cython = pd.Categorical(["a"]).copy
    assert plan(cython)[::2] == ("Categorical.copy", ["order"])
    gen = np.random.default_rng(0).normal
    assert plan(gen)[0] == "Generator.normal"
    # f2py objects answer `__name__` from C, through no dict
    p = Recorder([], {"draw_builtins": True})._plan(scipy.linalg.blas.daxpy)
    assert p is not None and p.name == "function daxpy"
