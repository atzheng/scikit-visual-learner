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
from machines.static import parameters_of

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


# -- what `inspect.signature` reads (PR #102 review) -----------------------------------------
C_CLASS = """
class C:
    def __call__(self, x=0):
        return x
"""
# C methods of student objects: a text signature makes `inspect` look at `__self__`
PROGRAMS["c_methods"] = (
    """
import collections

class Logged(dict):
    def __getattribute__(self, name):
        say("access", name)
        return super().__getattribute__(name)

class Items(list):
    __class__ = prop("__class__")

class Oops(Exception):
    def __getattribute__(self, name):
        say("oops access", name)
        return super().__getattribute__(name)

class M(type):
    def __getattribute__(cls, name):
        say("meta access", name)
        return type.__getattribute__(cls, name)

class Keys(dict, metaclass=M):
    pass

d = Logged(x=1)
print(d.get("x"), d.__str__(), d.__len__())
l = Items([3, 1])
l.append(2)
l.sort()
print(len(l), l.count(1))
e = Oops("a")
e.add_note("note")
print(Keys.fromkeys([1]).get(1))
p = functools.partial(d.get, "x")
w = functools.wraps(d.get)(lambda *a: d.get(*a))
cached = functools.lru_cache(d.get)
print(p(), w("x"), cached("x"))
"""
    + C_CLASS
)
PROGRAMS["init_wrapped"] = (
    """
class W(Noisy):
    pass

def init(self, a=1):
    pass
init.__wrapped__ = W()

class K:
    __init__ = init

def init2(self, a=1):
    pass
init2.__signature__ = W()

class J:
    __init__ = init2

class L:
    @functools.wraps(W())
    def __init__(self, a=1):
        pass

def new(cls, a=1):
    return object.__new__(cls)
new.__wrapped__ = W()

class N:
    __new__ = new

class M(type):
    def __call__(cls, *a):
        return type.__call__(cls, *a)
M.__call__.__wrapped__ = W()

class P(metaclass=M):
    pass

class M2(type):
    def __call__(cls, *a):
        return type.__call__(cls, *a)
M2.__call__.__signature__ = W()

class Q(metaclass=M2):
    pass

K(); J(); L(2); N(); P(); Q()
"""
    + C_CLASS
)
PROGRAMS["partialmethod"] = (
    """
class F(Noisy):
    def __call__(self, *a):
        return 1

class K:
    m = functools.partialmethod(F(), 1)
    n = functools.partialmethod(F(), self=1)

class J:
    __init__ = functools.partialmethod(F(), 1)

print(K().m(2), K.m(K(), 2))
J()
"""
    + C_CLASS
)
# `inspect` puts reprs in its error messages, and evaluates defaults named in text signatures
PROGRAMS["signature_errors"] = (
    """
class M(type):
    def __repr__(cls):
        say("meta repr")
        return "K"

class E(Exception, metaclass=M):
    pass

class Loud:
    def __repr__(self):
        say("repr")
        return "Loud"

def f():
    return 1

def q():
    return 1
q.__wrapped__ = functools.partial(f, Loud())  # arguments that do not fit
E()
print(q())

def g(x=1):
    return x
g.__text_signature__ = "(x=settings.value)"

class Settings(Noisy):
    pass
settings = Settings()

def h(x=1):
    return x
h.__annotate__ = lambda format: say("annotate", format) or {}
print(g(), h())
"""
    + C_CLASS
)


PROGRAMS["singledispatchmethod"] = """
class F(Noisy):
    def __get__(self, obj, cls=None):
        return self
    def __call__(self, *a):
        return 1

class K:
    m = functools.singledispatchmethod(F())

    @functools.singledispatchmethod
    def n(self, a):
        return a

# never passed on as values: their reprs would be previews, which run `__getattr__` on purpose
print(K().n(1), K.n(K(), 2), K().m(3), K.m(4))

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


ORDINARY = """
import abc, collections, dataclasses, enum, functools, typing
from sklearn.base import BaseEstimator, RegressorMixin
from sklearn.linear_model import Ridge

def plain(a, b=1, /, c=2, *d, e, f=3, **g): pass
def annotated(x: int, y: "str" = "s") -> None: pass

@functools.wraps(plain)
def wrapper(*a, **k): pass

@dataclasses.dataclass
class Point:
    x: int
    y: int = 0

class Pair(typing.NamedTuple):
    a: int
    b: int = 2

Row = collections.namedtuple("Row", "u v")

class Colour(enum.Enum):
    RED = 1

class Empty: pass
class Oops(Exception): pass
class Words(list): pass
class Mapping(dict): pass
class Init:
    def __init__(self, a, *, b=1): pass
    def method(self, x): pass
    @staticmethod
    def static(y): pass
    @classmethod
    def make(cls, z): pass
    part = functools.partialmethod(method, 1)
class Child(Init): pass
class New:
    def __new__(cls, n, m=0): return super().__new__(cls)
class Partly:
    __init__ = functools.partialmethod(Init.__init__, 1)
class Meta(type):
    def __new__(mcs, *a): return super().__new__(mcs, *a)
class Registered(metaclass=Meta):
    def __init__(self, r): pass
class Called(type):
    def __call__(cls, q, w=1): return q
class UsesCall(metaclass=Called): pass
class Abstract(abc.ABC):
    def __init__(self, k): pass
T = typing.TypeVar("T")
class Box(typing.Generic[T]):
    def __init__(self, item): pass
class Mean(RegressorMixin, BaseEstimator):
    def __init__(self, shift=0.0): self.shift = shift
    def fit(self, X, y=None): return self
class Tweaked(Ridge): pass

@functools.lru_cache
def cached(n): pass

@functools.singledispatch
def single(v, w=1): pass

class Callee:
    def __call__(self, p, q=1): pass

class AsInit: __init__ = Init
class AsStatic: __init__ = staticmethod(plain)
class AsClassmethod: __init__ = classmethod(plain)
class AsPartial: __init__ = functools.partial(plain, 1)
class AsObject: __init__ = Callee()
class AsNew: __new__ = Init
class AsNewClassmethod: __new__ = classmethod(plain)
class CallClass(type): __call__ = Init
class ByCallClass(metaclass=CallClass): pass
class CallStatic(type): __call__ = staticmethod(plain)
class ByCallStatic(metaclass=CallStatic): pass

OBJECTS = [
    plain, annotated, wrapper, lambda x, y: x, Point, Pair, Row, Colour, Empty, Oops, Words,
    Mapping, Init, Child, Init(1).method, Init.static, Init.make, Init(1).part, Init.part, New,
    Partly, Registered, UsesCall, Abstract, Box, Box[int], Mean, Mean().fit, 
    Mean().set_params, Tweaked, Tweaked().fit, cached, single, functools.partial(plain, 0, e=1),
    functools.partial(Init, b=2), Words().append, Mapping().get, Mapping.fromkeys, Words().sort,
    Oops().add_note, Empty().__str__, list[int], dict[str, int],
    AsInit, AsStatic, AsClassmethod, AsPartial, AsObject, AsNew, AsNewClassmethod, ByCallClass,
    ByCallStatic,
]
"""


def test_ordinary_student_code_keeps_the_labels_inspect_gives() -> None:
    import inspect
    from annotationlib import Format

    ns: dict[str, Any] = {"__name__": "__main__"}
    exec(compile(ORDINARY, "<student>", "exec"), ns)
    wrong = []
    for obj in ns["OBJECTS"]:
        try:
            sig = inspect.signature(obj, annotation_format=Format.STRING)
            want = [(n, p.kind) for n, p in sig.parameters.items()]
        except ValueError:
            want = None
        if parameters_of(obj) != want:
            wrong.append((obj, want, parameters_of(obj)))
    assert wrong == []


def test_method_wrappers_and_slotted_callables_are_decided_once() -> None:
    import gc
    import weakref

    class Slotted:
        __slots__ = ()
        __module__ = "__main__"  # a student's

        def __call__(self) -> None: ...

    class Holder:
        __slots__ = ("__wrapped__",)
        __module__ = "__main__"  # a student's

        def __call__(self) -> None: ...

    rec = Recorder([], {})
    decided: list[Any] = []
    decide = rec._decide
    rec._decide = lambda fn: decided.append(fn) or decide(fn)  # type: ignore[method-assign]
    for _ in range(3):
        rec._plan([1].__len__)
        rec._plan(Slotted())
    assert len(decided) == 2
    for _ in range(3):
        rec._plan(Holder())  # a slot may make one instance differ from the next
    assert len(decided) == 5
    ref = weakref.ref(Slotted)
    decided.clear()
    del Slotted
    gc.collect()
    assert ref() is None  # neither cache holds the class or an instance
