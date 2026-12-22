# ruff: noqa: E501
"""Docs source (svl-095): numpydoc parser, URL builder and resolution, against the installed docstrings."""

from __future__ import annotations

import json
import sys
import types
import warnings

# a lookup imports nothing, so the libraries these tests document are loaded here
import matplotlib.axes  # noqa: F401
import matplotlib.pyplot  # noqa: F401
import numpy
import pytest
import scipy.stats  # noqa: F401
import sklearn.linear_model  # noqa: F401
import sklearn.model_selection  # noqa: F401
import sklearn.preprocessing  # noqa: F401

from machines.docs import doc_url, docs, library_versions, parse_numpydoc

V = {
    "python": "3.14.2",
    "sklearn": "1.8.0",
    "pandas": "3.0.2",
    "numpy": "2.4.6",
    "scipy": "1.18.0",
    "matplotlib": "3.10.8",
}


def section(d: dict, title: str) -> dict:
    return next(s for s in d["sections"] if s["title"] == title)


def entry_names(d: dict, title: str) -> list[str]:
    return [e["name"] for e in section(d, title)["entries"]]


# -- parser on synthetic text ----------------------------------------------------------------


def test_parse_basic_numpydoc() -> None:
    p = parse_numpydoc(
        """Add two numbers.

        Longer text that is
        wrapped over lines.

        Parameters
        ----------
        a : int, default=1
            First :class:`~pkg.Thing` value.
        b
            Second.

        Returns
        -------
        int
            The sum.

        Raises
        ------
        ValueError
            If bad.

        See Also
        --------
        sub : Subtract.
        mul

        Examples
        --------
        >>> add(1, 2)
        3

        Some text.
        """
    )
    assert p["source"] == "numpydoc"
    assert p["summary"] == "Add two numbers."
    assert p["description"] == "Longer text that is wrapped over lines."
    sections = {s["title"]: s for s in p["sections"]}
    assert sections["Parameters"]["entries"] == [
        {"name": "a", "type": "int, default=1", "desc": "First Thing value."},
        {"name": "b", "type": "", "desc": "Second."},
    ]
    assert sections["Returns"]["entries"] == [{"name": "", "type": "int", "desc": "The sum."}]
    assert sections["Raises"]["entries"][0]["type"] == "ValueError"
    assert sections["See Also"]["items"] == [
        {"name": "sub", "desc": "Subtract."},
        {"name": "mul", "desc": ""},
    ]
    assert sections["Examples"]["blocks"] == [
        {"kind": "code", "text": ">>> add(1, 2)\n3"},
        {"kind": "text", "text": "Some text."},
    ]


def test_plain_and_none() -> None:
    p = parse_numpydoc("Just a sentence.\n\nAnd more.")
    assert p["source"] == "plain" and p["summary"] == "Just a sentence." and p["sections"] == []
    assert parse_numpydoc("")["source"] == "none"
    assert parse_numpydoc(None)["source"] == "none"  # type: ignore[arg-type]


def test_parser_never_raises_on_odd_text() -> None:
    for text in ["----", "x\n---\n", "Parameters\n----------", "\n\n  indented\n", ":ref:`a <b>`"]:
        parse_numpydoc(text)


# -- URL builder: exact strings --------------------------------------------------------------


@pytest.mark.parametrize(
    ("qualname", "kind", "url"),
    [
        (
            "sklearn.linear_model.LinearRegression",
            "class",
            "https://scikit-learn.org/1.8/modules/generated/sklearn.linear_model.LinearRegression.html",
        ),
        (
            "sklearn.linear_model.LinearRegression.fit",
            "method",
            "https://scikit-learn.org/1.8/modules/generated/sklearn.linear_model.LinearRegression.html"
            "#sklearn.linear_model.LinearRegression.fit",
        ),
        (
            "sklearn.model_selection.train_test_split",
            "function",
            "https://scikit-learn.org/1.8/modules/generated/sklearn.model_selection.train_test_split.html",
        ),
        (
            "pandas.read_csv",
            "function",
            "https://pandas.pydata.org/pandas-docs/version/3.0.2/reference/api/pandas.read_csv.html",
        ),
        (
            "pandas.DataFrame.mean",
            "method",
            "https://pandas.pydata.org/pandas-docs/version/3.0.2/reference/api/pandas.DataFrame.mean.html",
        ),
        ("numpy.mean", "function", "https://numpy.org/doc/2.4/reference/generated/numpy.mean.html"),
        (
            "numpy.ndarray.mean",
            "method",
            "https://numpy.org/doc/2.4/reference/generated/numpy.ndarray.mean.html",
        ),
        (
            "scipy.optimize.minimize",
            "function",
            "https://docs.scipy.org/doc/scipy-1.18.0/reference/generated/scipy.optimize.minimize.html",
        ),
        (
            "matplotlib.pyplot.plot",
            "function",
            "https://matplotlib.org/3.10.8/api/_as_gen/matplotlib.pyplot.plot.html",
        ),
        ("builtins.len", "function", "https://docs.python.org/3.14/library/functions.html#len"),
        ("builtins.list", "class", "https://docs.python.org/3.14/library/functions.html#func-list"),
        (
            "builtins.str.join",
            "method",
            "https://docs.python.org/3.14/library/stdtypes.html#str.join",
        ),
        (
            "builtins.ValueError",
            "class",
            "https://docs.python.org/3.14/library/exceptions.html#ValueError",
        ),
    ],
)
def test_doc_url_exact(qualname: str, kind: str, url: str) -> None:
    assert doc_url(qualname, kind, V) == url


def test_doc_url_none_cases() -> None:
    assert (
        doc_url("sklearn.linear_model._base.LinearRegression", "class", V) is None
    )  # private path
    assert doc_url("somelib.thing", "function", V) is None
    assert doc_url("builtins.nosuchthing", "function", V) is None
    assert doc_url("sklearn.linear_model.Ridge", "class", {**V, "sklearn": "1.9.dev0"}) is None
    assert doc_url("pandas.read_csv", "function", {"python": "3.14.2"}) is None  # not loaded


# -- real installed docstrings (same versions as Pyodide) ------------------------------------


def test_pinned_versions_match_the_url_tests() -> None:
    v = library_versions()
    assert v["sklearn"] == V["sklearn"] and v["pandas"] == V["pandas"]
    assert v["scipy"] == V["scipy"] and v["matplotlib"] == matplotlib.__version__ == V["matplotlib"]


def test_linear_regression_class() -> None:
    d = docs("sklearn.linear_model._base", "LinearRegression")
    assert d["qualname"] == "sklearn.linear_model.LinearRegression"
    assert d["kind"] == "class" and d["source"] == "numpydoc"
    assert d["summary"] == "Ordinary least squares Linear Regression."
    assert entry_names(d, "Parameters") == ["fit_intercept", "copy_X", "tol", "n_jobs", "positive"]
    assert "coef_" in entry_names(d, "Attributes")
    assert d["signature"].startswith("LinearRegression(*, fit_intercept=True")
    assert d["url"].endswith("/sklearn.linear_model.LinearRegression.html")
    assert section(d, "Examples")["blocks"][0]["kind"] == "code"


def test_linear_regression_fit_method() -> None:
    d = docs("sklearn.linear_model._base", "LinearRegression.fit")
    assert d["kind"] == "method" and d["signature"] == "fit(X, y, sample_weight=None)"
    assert entry_names(d, "Parameters") == ["X", "y", "sample_weight"]
    assert section(d, "Returns")["entries"][0]["name"] == "self"
    assert d["url"].endswith("LinearRegression.html#sklearn.linear_model.LinearRegression.fit")


def test_method_inherited_from_a_base_class_uses_the_owner_page() -> None:
    d = docs("sklearn.linear_model._ridge", "Ridge.predict")
    assert d["qualname"] == "sklearn.linear_model.Ridge.predict"
    assert d["source"] == "numpydoc" and d["summary"]
    assert d["url"].endswith("Ridge.html#sklearn.linear_model.Ridge.predict")


def test_pandas_read_csv_resolves_to_public_path() -> None:
    d = docs("pandas.io.parsers.readers", "read_csv")
    assert d["qualname"] == "pandas.read_csv"
    names = entry_names(d, "Parameters")
    assert names[0] == "filepath_or_buffer" and "sep" in names and len(names) > 30
    assert (
        d["url"]
        == f"https://pandas.pydata.org/pandas-docs/version/{V['pandas']}/reference/api/pandas.read_csv.html"
    )
    assert section(d, "Returns")["entries"]


def test_pandas_dataframe_method() -> None:
    d = docs("pandas.core.frame", "DataFrame.mean")
    assert d["qualname"] == "pandas.DataFrame.mean" and d["kind"] == "method"
    assert "axis" in entry_names(d, "Parameters")
    assert section(d, "See Also")["items"]


def test_numpy_mean() -> None:
    d = docs("numpy", "mean")
    assert d["qualname"] == "numpy.mean" and d["source"] == "numpydoc"
    assert entry_names(d, "Parameters")[:2] == ["a", "axis"]
    assert d["url"] == "https://numpy.org/doc/2.4/reference/generated/numpy.mean.html"


def test_numpy_method_signature_line_is_not_the_summary() -> None:
    d = docs("numpy", "ndarray.mean")
    assert d["qualname"] == "numpy.ndarray.mean"
    assert not d["summary"].startswith("a.mean(")


def test_train_test_split() -> None:
    d = docs("sklearn.model_selection._split", "train_test_split")
    assert d["qualname"] == "sklearn.model_selection.train_test_split"
    assert entry_names(d, "Parameters")[0] == "*arrays"
    assert d["url"].endswith("/sklearn.model_selection.train_test_split.html")


def test_scipy_and_matplotlib() -> None:
    d = docs("scipy.optimize._minimize", "minimize")
    assert d["qualname"] == "scipy.optimize.minimize" and d["source"] == "numpydoc"
    assert (
        d["url"]
        == f"https://docs.scipy.org/doc/scipy-{V['scipy']}/reference/generated/scipy.optimize.minimize.html"
    )
    m = docs("matplotlib.axes._axes", "Axes.plot")
    assert m["qualname"] == "matplotlib.axes.Axes.plot"
    p = docs("matplotlib.pyplot", "plot")
    assert p["qualname"] == "matplotlib.pyplot.plot" and p["summary"]


def test_builtins() -> None:
    d = docs("builtins", "len")
    assert d["qualname"] == "builtins.len" and d["source"] == "plain"
    assert d["summary"] == "Return the number of items in a container."
    assert d["url"].endswith("/library/functions.html#len")
    m = docs("builtins", "list.append")
    assert m["kind"] == "method" and m["url"].endswith("stdtypes.html#list.append")


STUDENT = '''
def area(w, h=2) -> float:
    """Area of a rectangle.

    Parameters
    ----------
    w : float
        Width.
    """
    return w * h

class Box:
    """A box."""
    def __init__(self, size):
        pass
    def grow(self, by):
        """Make it bigger."""

class Plain:
    def __init__(self, x):
        """Takes x."""

def nodoc(): pass
'''


def test_student_function_class_method_and_none() -> None:
    d = docs("__main__", "area", STUDENT)
    assert d["kind"] == "function" and d["url"] is None and d["source"] == "numpydoc"
    assert d["signature"] == "area(w, h=2) -> float"
    assert entry_names(d, "Parameters") == ["w"]
    b = docs("__main__", "Box", STUDENT)
    assert b["kind"] == "class" and b["summary"] == "A box." and b["signature"] == "Box(size)"
    g = docs("__main__", "Box.grow", STUDENT)
    assert g["kind"] == "method" and g["signature"] == "grow(by)" and g["source"] == "plain"
    assert docs("__main__", "Plain", STUDENT)["summary"] == "Takes x."
    n = docs("__main__", "nodoc", STUDENT)
    assert n["source"] == "none" and n["summary"] == "" and n["signature"] == "nodoc()"


def test_student_code_is_never_executed() -> None:
    src = "import os\nos.environ['DOCS_RAN'] = '1'\ndef f():\n    '''Doc.'''\n"
    docs("__main__", "f", src)
    import os

    assert "DOCS_RAN" not in os.environ


def test_unresolvable_is_a_none_doc_and_json_safe() -> None:
    for module, name, source in [
        ("nosuchmodule.sub", "thing", None),
        ("sklearn.linear_model", "Missing.fit", None),
        ("__main__", "ghost", STUDENT),
        ("__main__", "f", "def broken(:"),
        (None, "sklearn.linear_model.LinearRegression.fit", None),
    ]:
        d = docs(module, name, source)
        json.dumps(d)
        if name in ("ghost", "Missing.fit", "thing") or source == "def broken(:":
            assert d["source"] == "none"
    full = docs(None, "sklearn.linear_model.LinearRegression.fit")
    assert full["qualname"] == "sklearn.linear_model.LinearRegression.fit"
    assert full["source"] == "numpydoc"


def test_every_result_is_json_serialisable() -> None:
    for module, name in [
        ("sklearn.linear_model._base", "LinearRegression"),
        ("pandas.io.parsers.readers", "read_csv"),
        ("numpy", "mean"),
        ("builtins", "len"),
    ]:
        json.dumps(docs(module, name))


# -- attributes (svl-3du) --------------------------------------------------------------------


def test_attribute_url_builder() -> None:
    q = "sklearn.linear_model.LinearRegression.coef_"
    assert (
        doc_url(q, "attribute", V)
        == "https://scikit-learn.org/1.8/modules/generated/sklearn.linear_model.LinearRegression.html"
    )
    assert (
        doc_url("pandas.DataFrame.shape", "attribute", V)
        == "https://pandas.pydata.org/pandas-docs/version/3.0.2/reference/api/pandas.DataFrame.shape.html"
    )
    assert (
        doc_url("numpy.ndarray.shape", "attribute", V)
        == "https://numpy.org/doc/2.4/reference/generated/numpy.ndarray.shape.html"
    )
    assert (
        doc_url("scipy.sparse.csr_matrix.nnz", "attribute", V)
        == "https://docs.scipy.org/doc/scipy-1.18.0/reference/generated/scipy.sparse.csr_matrix.html"
    )
    assert doc_url("sklearn.linear_model.Ridge._private", "attribute", V) is None
    assert doc_url("somelib.Thing.x", "attribute", V) is None
    assert doc_url(q, "attribute", {**V, "sklearn": "1.9.dev0"}) is None


def test_fitted_attributes_resolve_to_their_attributes_entries() -> None:
    d = docs("sklearn.linear_model._base", "LinearRegression.coef_", None, True)
    assert d["qualname"] == "sklearn.linear_model.LinearRegression.coef_"
    assert d["kind"] == "attribute" and d["signature"] is None and d["source"] == "numpydoc"
    assert d["summary"].startswith("Estimated coefficients for the linear regression problem.")
    assert section(d, "Type")["text"].startswith("array of shape (n_features, )")
    assert d["url"].endswith("/sklearn.linear_model.LinearRegression.html")
    i = docs("sklearn.linear_model._base", "LinearRegression.intercept_", None, True)
    assert i["summary"].startswith("Independent term in the linear model.")
    f = docs("sklearn.linear_model._base", "LinearRegression.feature_names_in_", None, True)
    assert f["source"] == "numpydoc" and "feature" in f["summary"].lower()


def test_constructor_parameter_resolves_to_its_parameters_entry() -> None:
    d = docs("sklearn.linear_model._ridge", "Ridge.alpha", None, True)
    assert d["qualname"] == "sklearn.linear_model.Ridge.alpha"
    assert d["summary"].startswith("Constant that multiplies the L2 term")
    assert d["url"].endswith("/sklearn.linear_model.Ridge.html")


def test_property_resolves_to_its_own_docstring() -> None:
    d = docs("pandas.core.frame", "DataFrame.shape", None, True)
    assert d["qualname"] == "pandas.DataFrame.shape" and d["kind"] == "attribute"
    assert d["summary"] == "Return a tuple representing the dimensionality of the DataFrame."
    assert d["url"].endswith("/reference/api/pandas.DataFrame.shape.html")


def test_unknown_attribute_is_none() -> None:
    for module, name in [
        ("sklearn.linear_model", "LinearRegression.no_such_attr_"),
        ("sklearn.linear_model", "NoSuchClass.coef_"),
        ("nosuchmodule", "A.b"),
    ]:
        d = docs(module, name, None, True)
        json.dumps(d)
        assert d["source"] == "none" and d["url"] is None and d["kind"] == "attribute"


def test_resolution_runs_no_property_or_getattr() -> None:
    import sys
    import types

    ran: list[str] = []

    class Trap:
        """A class.

        Attributes
        ----------
        documented_ : int
            Listed here.
        """

        @property
        def boom(self) -> int:
            """Explodes when read."""
            ran.append("property")
            raise RuntimeError("property ran")

        def __getattr__(self, name: str) -> int:
            ran.append(name)
            raise RuntimeError("__getattr__ ran")

    mod = types.ModuleType("svl_trap")
    Trap.__module__ = "svl_trap"
    mod.Trap = Trap  # type: ignore[attr-defined]
    sys.modules["svl_trap"] = mod
    try:
        assert docs("svl_trap", "Trap.boom", None, True)["summary"] == "Explodes when read."
        assert docs("svl_trap", "Trap.documented_", None, True)["summary"] == "Listed here."
        assert docs("svl_trap", "Trap.missing", None, True)["source"] == "none"
    finally:
        del sys.modules["svl_trap"]
    assert ran == []


STUDENT_ATTRS = '''
class Model:
    """A model.

    Parameters
    ----------
    lr : float
        Learning rate.

    Attributes
    ----------
    weights_ : list
        The learned weights.
    """
    def __init__(self, lr):
        self.lr = lr

class Bare:
    """No sections."""
'''


def test_student_class_attributes() -> None:
    d = docs("__main__", "Model.weights_", STUDENT_ATTRS, True)
    assert d["kind"] == "attribute" and d["url"] is None and d["source"] == "numpydoc"
    assert d["summary"] == "The learned weights." and section(d, "Type")["text"] == "list"
    assert docs("__main__", "Model.lr", STUDENT_ATTRS, True)["summary"] == "Learning rate."
    assert docs("__main__", "Bare.weights_", STUDENT_ATTRS, True)["source"] == "none"
    assert docs("__main__", "Model.nope_", STUDENT_ATTRS, True)["source"] == "none"
    assert docs("__main__", "Ghost.x", STUDENT_ATTRS, True)["source"] == "none"


# -- functions, constructors and modules (svl-2k0) -------------------------------------------


@pytest.mark.parametrize(
    ("name", "qualname", "kind"),
    [
        (
            "sklearn.model_selection.train_test_split",
            "sklearn.model_selection.train_test_split",
            "function",
        ),
        ("pandas.read_csv", "pandas.read_csv", "function"),
        ("numpy.zeros", "numpy.zeros", "function"),
        ("numpy.sqrt", "numpy.sqrt", "function"),
        ("pandas.DataFrame", "pandas.DataFrame", "class"),
        ("sklearn.preprocessing.StandardScaler", "sklearn.preprocessing.StandardScaler", "class"),
        ("pandas", "pandas", "module"),
        ("numpy", "numpy", "module"),
        ("sklearn", "sklearn", "module"),
        ("sklearn.linear_model", "sklearn.linear_model", "module"),
    ],
)
def test_imported_names_and_modules(name: str, qualname: str, kind: str) -> None:
    d = docs(None, name)
    assert (d["qualname"], d["kind"]) == (qualname, kind)
    assert d["summary"] and not d["summary"].startswith(("=", "-"))
    assert not d["summary"].endswith("=")
    json.dumps(d)


def test_c_function_and_classmethod() -> None:
    assert section(docs("numpy", "zeros"), "Parameters")
    d = docs("pandas", "DataFrame.from_dict")
    assert d["qualname"] == "pandas.DataFrame.from_dict"
    assert d["signature"].startswith("from_dict(data")


def test_constructor_documents_the_init_parameters() -> None:
    d = docs("sklearn.preprocessing._data", "StandardScaler")
    assert d["kind"] == "class"
    assert "with_mean" in entry_names(d, "Parameters")
    assert d["signature"].startswith("StandardScaler(*, copy=True")


def test_builtins_and_lambdas() -> None:
    assert docs("builtins", "len")["summary"]
    assert docs("__main__", "<lambda>", "f = lambda x: x\n")["source"] == "none"


def test_a_module_lists_its_public_members() -> None:
    d = docs(None, "sklearn.linear_model")
    assert "`LinearRegression`" in section(d, "Public members")["text"]
    assert d["url"] and d["url"].endswith("/api/sklearn.linear_model.html")


@pytest.mark.parametrize("name", ["numpy.pi", "numpy.inf", "numpy.r_", "numpy.newaxis"])
def test_a_value_does_not_show_its_types_docstring(name: str) -> None:
    assert docs(None, name)["source"] == "none"


def test_nothing_is_imported_printed_or_warned(capsys: pytest.CaptureFixture[str]) -> None:
    targets = [
        (None, "colorsys"),
        (None, "colorsys.rgb_to_hsv"),
        ("colorsys", "rgb_to_hsv"),
        (None, "sklearn.cross_decomposition"),
        ("sklearn.cross_decomposition", "PLSRegression"),
        (None, "scipy.io.wavfile.read"),
        (None, "pandas"),
        (None, "numpy"),
        (None, "sklearn"),
        (None, "numpy.core"),
        (None, "sklearn.datasets_that_do_not_exist"),
    ]
    for name in ("colorsys", "sklearn.cross_decomposition"):
        sys.modules.pop(name, None)
    before = set(sys.modules)
    with warnings.catch_warnings(record=True) as seen:
        warnings.simplefilter("always")
        results = [docs(m, n) for m, n in targets]
    assert set(sys.modules) - before == set()
    assert not seen
    assert capsys.readouterr().out == ""
    assert [r["source"] for r in results[:3]] == ["none", "none", "none"]


def test_no_module_getattr_property_or_annotation_runs() -> None:
    ran: list[str] = []
    mod = types.ModuleType("svl_probe")

    def getattr_(name: str) -> object:
        ran.append(name)
        raise AttributeError(name)

    class Sneaky:
        @property
        def __doc__(self) -> str:  # type: ignore[override]
            ran.append("__doc__")
            return "x"

        def __call__(self) -> None:
            ran.append("__call__")

    exec(
        "def f(x: ran.append('annotation') = 1) -> None:\n    'Doc of f.'",
        {"ran": ran, "__name__": "svl_probe"},
        mod.__dict__,
    )
    mod.__dict__["__getattr__"] = getattr_
    mod.__dict__["thing"] = Sneaky()
    sys.modules["svl_probe"] = mod
    try:
        assert docs(None, "svl_probe.missing")["source"] == "none"
        assert docs("svl_probe", "missing")["source"] == "none"
        assert docs(None, "svl_probe.thing")["source"] == "none"
        assert docs(None, "svl_probe.thing.attr")["source"] == "none"
        assert docs(None, "svl_probe.f")["summary"] == "Doc of f."
        assert docs(None, "svl_probe")["kind"] == "module"
    finally:
        del sys.modules["svl_probe"]
    assert ran == []


def test_a_student_object_in_a_library_namespace_is_not_library_documentation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def mine() -> None:
        """Mine."""

    mine.__module__ = "__main__"
    monkeypatch.setattr(numpy, "zeros", mine)
    assert docs(None, "numpy.zeros")["source"] == "none"


SHADOWED = """
def f(a):
    '''First.'''

f(1)

if True:
    @staticmethod
    def f(b):
        '''Second.'''

class C:
    def m(self):
        '''A method.'''

def g():
    '''Only g.'''

g = 3
"""


def test_a_name_defined_twice_needs_the_line() -> None:
    assert docs("__main__", "f", SHADOWED)["source"] == "none"
    assert docs("__main__", "f", SHADOWED, line=2)["summary"] == "First."
    for line in (8, 9):  # the decorator's line or the def's
        assert docs("__main__", "f", SHADOWED, line=line)["summary"] == "Second."
    assert docs("__main__", "f", SHADOWED, line=5)["source"] == "none"
    assert docs("__main__", "C.m", SHADOWED, line=12)["summary"] == "A method."
    # the name was rebound, the definition asked about is still the one shown
    assert docs("__main__", "g", SHADOWED, line=16)["summary"] == "Only g."


def test_unloaded_marks_only_modules_not_yet_imported(monkeypatch: pytest.MonkeyPatch) -> None:
    import sklearn
    import sklearn.cluster  # noqa: F401

    monkeypatch.delitem(sys.modules, "sklearn.cluster")
    monkeypatch.delattr(sklearn, "cluster")
    assert docs("sklearn.cluster", "KMeans")["unloaded"] is True
    assert docs("sklearn.cluster", "KMeans.fit", attr=False)["unloaded"] is True
    assert docs(None, "sklearn.cluster.KMeans")["unloaded"] is True
    assert "sklearn.cluster" not in sys.modules  # looking did not import it
    # really no documentation: the module is there, or the name is no module
    assert "unloaded" not in docs("sklearn", "nonsense")
    assert "unloaded" not in docs(None, "sklearn.nonsense")
    assert "unloaded" not in docs("__main__", "nodoc", source="def nodoc(): pass")
