"""svl-8pm: `ValueSummary.module` (the class's module) and the module of ufunc events."""

from __future__ import annotations

import contextlib
import io
from typing import Any

from machines import runtime
from machines.docs import docs

HOSTILE = """\
import sys, types
import sklearn.linear_model

class Meta(type):
    @property
    def __module__(cls):
        print("metaclass property ran")
        return "sklearn"

class Prop(metaclass=Meta):
    pass

class Liar:
    pass
Liar.__module__ = "sklearn.evil"

class Borrowed:
    pass
Borrowed.__module__ = "sklearn.linear_model"
Borrowed.__qualname__ = "LinearRegression"

class Number:
    pass
Number.__module__ = 3

class Word(str):
    def __hash__(self):
        print("hashed")
        return 0

class Sub:
    pass
Sub.__module__ = Word("sklearn")

lazy = types.ModuleType("lazy")
def _getattr(name):
    print("module getattr ran", name)
    raise AttributeError(name)
lazy.__getattr__ = _getattr
sys.modules["lazy"] = lazy

class Lazy:
    pass
Lazy.__module__ = "lazy"

prop = Prop()
liar = Liar()
borrowed = Borrowed()
number = Number()
sub = Sub()
lazy_one = Lazy()
print("done")
"""

CLASSES = """\
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.linear_model import LinearRegression
from sklearn.pipeline import make_pipeline
from sklearn.utils import Bunch

class Listings(pd.DataFrame):
    pass

def make():
    class Inner:
        pass
    return Inner()

pipe = make_pipeline(LinearRegression())
inner = make()
mine = Listings({"a": [1]})
df = pd.DataFrame({"a": [1]})
fig = plt.figure()
ax = fig.gca()
bunch = Bunch(a=1)
things = [1, 2]
n = 3
"""

UFUNCS = """\
import numpy as np
from scipy.special import expit, log1p, cbrt, exp2, expm1
x = np.arange(3.0)
a = expit(x)
b = log1p(x)
c = cbrt(x)
d = exp2(x)
e = expm1(x)
f = np.log1p(x)
own = np.frompyfunc(lambda v: v, 1, 1)
g = own(x)
"""


def run(source: str) -> tuple[dict[str, Any], str]:
    log = runtime.record(source, {})
    return log, "".join(o["text"] for o in log["output"])


def modules(log: dict[str, Any]) -> dict[str, str | None]:
    """name -> recorded module of the value the name was last bound to."""
    return {
        name: log["values"][tok].get("module")
        for _, name, tok in log["scopes"][0]["bindings"]
        if tok
    }


def plain_output(source: str) -> str:
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        exec(compile(source, "<plain>", "exec"), {"__name__": "__main__"})
    return out.getvalue()


def test_class_modules_of_library_and_student_classes() -> None:
    log, _ = run(CLASSES)
    assert log["status"] == "ok", log["error"]
    m = modules(log)
    assert m["pipe"] == "sklearn.pipeline"
    assert m["inner"] == "__main__"
    assert m["mine"] == "__main__"
    assert m["df"] == "pandas"
    assert m["fig"] == "matplotlib.figure"
    assert m["ax"] == "matplotlib.axes._axes"
    assert m["bunch"] == "sklearn.utils._bunch"
    assert m["things"] == "builtins"
    assert m["n"] is None


def test_reading_a_class_module_runs_no_student_code_and_trusts_no_lie() -> None:
    import sys

    try:
        log, out = run(HOSTILE)
        assert log["status"] == "ok", log["error"]
        assert out == plain_output(HOSTILE) == "done\n"
        m = modules(log)
        for name in ("liar", "borrowed", "number", "sub", "lazy_one"):
            assert m[name] is None, name
        assert m["prop"] == "__main__"  # the class's own namespace, not the metaclass property
    finally:
        sys.modules.pop("lazy", None)


def test_class_modules_are_deterministic() -> None:
    assert run(CLASSES)[0]["values"] == run(CLASSES)[0]["values"]


def test_ufunc_events_name_the_module_that_holds_them() -> None:
    log, _ = run(UFUNCS)
    assert log["status"] == "ok", log["error"]
    got = [(e["name"], e["module"]) for e in log["events"] if e["kind"] == "function"]
    assert got == [
        ("arange", "numpy"),
        ("expit", "scipy.special"),
        ("log1p", "scipy.special"),
        ("cbrt", "scipy.special"),
        ("exp2", "scipy.special"),
        ("expm1", "scipy.special"),
        ("log1p", "numpy"),
        ("frompyfunc", "numpy"),
        ("<lambda> (vectorized)", None),
    ]


def test_scipy_ufunc_events_open_scipy_docs() -> None:
    log, _ = run(UFUNCS)
    for e in log["events"]:
        if e["name"] in ("expit", "cbrt", "exp2", "expm1") or e["module"] == "scipy.special":
            d = docs(e["module"], e["name"])
            assert d["qualname"] == f"scipy.special.{e['name']}"
            assert "docs.scipy.org" in d["url"]


def test_ufuncs_are_drawn_as_before_and_by_their_own_package() -> None:
    def names(draw: list[str]) -> list[str]:
        log = runtime.record(UFUNCS, {"draw_modules": draw})
        return [e["name"] for e in log["events"] if e["name"] == "expit"]

    assert names(["numpy"]) == names(["scipy"]) == ["expit"]
    assert names(["pandas"]) == []


def test_a_replaced_numpy_module_is_not_asked_for_ufunc() -> None:
    src = """\
import sys
import numpy as np

class Fake:
    def __getattr__(self, name):
        print("getattr", name)
        raise AttributeError(name)

sys.modules["numpy"] = Fake()
try:
    print("hello")
    x = np.add(1, 2)
finally:
    sys.modules["numpy"] = np
"""
    log, out = run(src)
    assert log["status"] == "ok", log["error"]
    assert "getattr ufunc" not in out
