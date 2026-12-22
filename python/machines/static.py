"""Reading the student's objects without running student code (svl-l6f).

Between a student's call and the real one the recorder looks at the callable and its arguments.
`getattr`, `isinstance`, `hash` and `==` can all run the student's `__getattr__`, `__class__`
property, metaclass `__hash__` and so on, so none of them is used on an object of theirs: classes
are read through `type`'s own descriptors, instances through their class and instance dicts, and
only C descriptors (getset and member) are invoked. An object of a library type with no Python
`__getattr__` is read with plain `getattr`, since C types may answer in ways no dict shows.
Test types with `issubclass(type(obj), C)` where `C`'s metaclass is exactly `type`, and
`real_subclass` where it is not.
"""

from __future__ import annotations

import functools
import inspect
import types
import weakref
from annotationlib import Format
from collections.abc import Callable, Mapping
from typing import Any

__all__ = [
    "MISSING",
    "declared_module",
    "exact_str",
    "instance_dict",
    "mro_of",
    "namespace_of",
    "real_subclass",
    "renames_instances",
    "parameters_of",
    "read_from_type_alone",
    "static_attr",
    "type_name",
    "type_qualname",
    "written_by_student",
]

MISSING: Any = object()

_TYPE = type.__dict__
_C_DESCRIPTORS = (types.GetSetDescriptorType, types.MemberDescriptorType)
# hooks of a metaclass that looking anything up on its classes may run
_SINGLE_METHOD: Any = getattr(functools, "_singledispatchmethod_get", None)  # private
_DECIDING = (
    "__code__",
    "__wrapped__",
    "__module__",
    "__name__",
    "__qualname__",
    "__signature__",
    "__partialmethod__",
)
_META_HOOKS = (
    "__getattr__",
    "__getattribute__",
    "__signature__",
    "__wrapped__",
    "__text_signature__",
    "__class__",
    "__name__",
    "__qualname__",
    "__module__",
    "__mro__",
    "__dict__",
)


# `type`'s own getters, bound once: they are read on every recorded call
mro_of: Callable[[type], tuple[type, ...]] = _TYPE["__mro__"].__get__
namespace_of: Callable[[type], Mapping[str, Any]] = _TYPE["__dict__"].__get__  # a class's own
type_name: Callable[[type], str] = _TYPE["__name__"].__get__
type_qualname: Callable[[type], str] = _TYPE["__qualname__"].__get__


def declared_module(cls: type) -> str | None:
    """What ``cls.__module__`` says, read without running student code: ``type``'s own descriptor
    (never a metaclass property), and only an exact ``str``. Use this, not ``cls.__module__``."""
    try:
        module = _TYPE["__module__"].__get__(cls)
    except Exception:
        return None
    return module if type(module) is str else None


def exact_str(value: Any) -> str | None:
    """``value`` as a plain ``str`` (no method of a ``str`` subclass runs), else None."""
    return str.__str__(value) if issubclass(type(value), str) else None


def real_subclass(cls: type, base: type) -> bool:
    """`issubclass` by the MRO alone, for a `base` (an ABC) that would hash or ask `cls`."""
    return type.__subclasscheck__(base, cls)


def written_by_student(cls: type) -> bool:
    """A class a student may have written: module `__main__`, or one that only code would tell."""
    module = declared_module(cls)
    if module is None:  # a C type may hold a descriptor there (cython's function types)
        return not issubclass(type(namespace_of(cls).get("__module__")), _C_DESCRIPTORS)
    return module == "__main__"


def _students(cls: type) -> list[type]:
    """The classes in an MRO that a student may have written."""
    return [k for k in mro_of(cls) if written_by_student(k)]


def _library_object(t: type) -> bool:
    """Is reading an attribute of a `t` instance free of student code, and of forwarding?"""
    if t is weakref.ProxyType or t is weakref.CallableProxyType:
        return False
    if issubclass(t, types.ModuleType):
        return False  # a module's `__getattr__` lives in its dict
    if _students(type(t)):
        return False
    for klass in mro_of(t):
        if klass is object:
            continue
        if written_by_student(klass):
            return False
        ns = namespace_of(klass)
        # a Python-level one may forward to an object of the student's (Mock, wrappers)
        if type(ns.get("__getattr__")) is types.FunctionType:
            return False
        if type(ns.get("__getattribute__")) is types.FunctionType:
            return False
    return True


def _class_attr(cls: type, name: str) -> Any:
    for klass in mro_of(cls):
        ns = namespace_of(klass)
        if name in ns:
            return ns[name]
    return MISSING


def instance_dict(obj: Any) -> dict[str, Any] | None:
    """``obj.__dict__`` through the C descriptor of its class (never a property of that name)."""
    for klass in mro_of(type(obj)):
        descr = namespace_of(klass).get("__dict__")
        if issubclass(type(descr), _C_DESCRIPTORS):
            try:
                attrs = descr.__get__(obj)
            except Exception:
                return None
            return attrs if issubclass(type(attrs), dict) else None
    return None


def _builtin_qualname(fn: types.BuiltinFunctionType) -> str:
    """CPython's own rule, which would ask a class for `__qualname__` through its metaclass."""
    owner = fn.__self__
    if owner is None:
        return fn.__qualname__  # a function, or a C static method: no lookup on a student's
    if issubclass(type(owner), types.ModuleType):
        return fn.__name__
    cls = owner if issubclass(type(owner), type) else type(owner)
    return f"{type_qualname(cls)}.{fn.__name__}"


def _single_method_attr(obj: Any, name: str) -> Any:
    """A bound `singledispatchmethod`. It answers these through a property and a `__getattr__`,
    both of which hand on to the student's function, so that function is read in their place."""
    attrs = instance_dict(obj) or {}
    if name not in ("__wrapped__", "__name__", "__qualname__"):
        return attrs.get(name, MISSING)
    func = static_attr(attrs.get("_unbound", MISSING), "func")
    return func if name == "__wrapped__" else static_attr(func, name)


def read_from_type_alone(t: type) -> bool:
    """Can nothing the recorder reads of a `t` instance differ from one instance to another?"""
    for klass in mro_of(t):
        ns = namespace_of(klass)
        if issubclass(type(ns.get("__dict__")), _C_DESCRIPTORS):
            return False
        if any(issubclass(type(ns.get(n)), _C_DESCRIPTORS) for n in _DECIDING):
            return False  # a slot
    return True


def static_attr(obj: Any, name: str) -> Any:
    """What `obj.name` holds, or MISSING when reading it would take running code to find out."""
    t = type(obj)
    while t is types.MethodType:  # a bound method forwards reads to its function
        obj = obj.__func__
        t = type(obj)
    if t is types.BuiltinFunctionType and name == "__qualname__":
        return _builtin_qualname(obj)
    if t is types.FunctionType or t is types.BuiltinFunctionType:
        return getattr(obj, name, MISSING)
    if t is types.GenericAlias:
        return static_attr(obj.__origin__, name)
    if t is _SINGLE_METHOD:
        return _single_method_attr(obj, name)
    if issubclass(t, type):
        if name == "__name__":
            return type_name(obj)
        if name == "__qualname__":
            return type_qualname(obj)
        if name == "__module__":  # the class's, not what its namespace holds for instances
            try:
                return _TYPE["__module__"].__get__(obj)
            except Exception:
                return MISSING
        return _class_attr(obj, name)
    if _library_object(t):
        try:
            return getattr(obj, name, MISSING)
        except Exception:
            return MISSING
    found = _class_attr(t, name)
    kind = type(found)
    if found is not MISSING:
        if issubclass(kind, _C_DESCRIPTORS):
            try:
                return found.__get__(obj)
            except Exception:
                return MISSING
        if (
            _class_attr(kind, "__set__") is not MISSING
            or _class_attr(kind, "__delete__") is not MISSING
        ):
            return MISSING  # a property or the like: it would run
    attrs = instance_dict(obj)
    if attrs is not None:
        value = dict.get(attrs, name, MISSING)
        if value is not MISSING:
            return value
    if found is MISSING or issubclass(kind, (types.FunctionType, staticmethod)):
        return found
    return MISSING if _class_attr(kind, "__get__") is not MISSING else found


def renames_instances(meta: type) -> bool:
    """Can reading ``cls.__name__`` run code of this metaclass?"""
    return meta is not type and any(
        "__name__" in namespace_of(m) or "__getattribute__" in namespace_of(m)
        for m in mro_of(meta)
        if m is not type and m is not object
    )


# -- parameters ------------------------------------------------------------------------------
#
# `inspect.signature` reads far more than the callable: `__wrapped__`, `__signature__` and
# `__partialmethod__` of every link, `__text_signature__` (whose defaults it evaluates),
# annotations, `isinstance` tests of `__self__`, metaclass and class attributes, and the `repr`
# of whatever it cannot read, for its error message. So the walk is repeated here in its order
# with static reads, and `inspect` is handed only what is a library's in every one of those
# respects. Only names and kinds are wanted, which a student function's code object holds.

Parameters = list[tuple[str, Any]]
_P = inspect.Parameter
_UNREADABLE: Any = object()  # there, or possibly there, but only running code would tell
_DEPTH_MAX = 12
_COURSE = frozenset({"numpy", "pandas", "scipy", "sklearn", "matplotlib"})
_DESCRIPTORS = (
    types.MethodDescriptorType,
    types.WrapperDescriptorType,
    types.ClassMethodDescriptorType,
)
_C_CALLABLES = (types.BuiltinFunctionType, types.MethodWrapperType, *_DESCRIPTORS)


def parameters_of(fn: Any) -> Parameters | None:
    """(name, kind) of each parameter, as `inspect.signature(fn)` lists them, or None."""
    try:
        return _parameters(fn, 0)
    except Exception:
        return None


def _inspected(obj: Any) -> Parameters:
    # annotations are lazy: asking for their values would evaluate them
    sig = inspect.signature(obj, annotation_format=Format.STRING)
    return _listed(sig)


def _listed(sig: inspect.Signature) -> Parameters:
    return [(n, q.kind) for n, q in sig.parameters.items()]


def _lookup(obj: Any, name: str) -> Any:
    """`static_attr`, telling an absent attribute from one that cannot be read."""
    value = static_attr(obj, name)
    if value is MISSING and not _library_object(type(obj)):
        if _class_attr(type(obj), name) is not MISSING:
            return _UNREADABLE
    return value


def _drop_first(params: Parameters | None) -> Parameters | None:
    """The parameters of a function, bound."""
    if not params or params[0][1] in (_P.VAR_KEYWORD, _P.KEYWORD_ONLY):
        return None
    return params if params[0][1] is _P.VAR_POSITIONAL else params[1:]


def _from_code(code: types.CodeType) -> Parameters:
    names, pos, total = code.co_varnames, code.co_posonlyargcount, code.co_argcount
    kwonly = code.co_kwonlyargcount
    out = [
        (n, _P.POSITIONAL_ONLY if i < pos else _P.POSITIONAL_OR_KEYWORD)
        for i, n in enumerate(names[:total])
    ]
    rest = total + kwonly
    if code.co_flags & inspect.CO_VARARGS:
        out.append((names[rest], _P.VAR_POSITIONAL))
        rest += 1
    out.extend((n, _P.KEYWORD_ONLY) for n in names[total : total + kwonly])
    if code.co_flags & inspect.CO_VARKEYWORDS:
        out.append((names[rest], _P.VAR_KEYWORD))
    return out


def _apply_partial(
    params: Parameters | None, args: Any, keywords: Any, extra: tuple[Any, ...] = ()
) -> inspect.Signature | None:
    """What `partial` leaves of `params` (`inspect`'s own rules)."""
    if params is None or type(args) is not tuple or type(keywords) is not dict:
        return None
    sig = inspect.Signature([_P(n, kind) for n, kind in params])
    # checked first: on a misfit `inspect` would print the arguments into its error
    sig.bind_partial(*extra, *args, **keywords)
    applied = types.SimpleNamespace(args=args, keywords=keywords)
    return inspect._signature_get_partial(sig, applied, extra)  # type: ignore[attr-defined]


def _partialmethod(pm: Any, depth: int) -> Parameters | None:
    """An unbound `partialmethod`: its function's parameters, the first one kept."""
    wrapped = _parameters(static_attr(pm, "func"), depth + 1)
    args = static_attr(pm, "args")
    sig = _apply_partial(wrapped, args, static_attr(pm, "keywords"), (None,))
    if sig is None or not wrapped:
        return None
    params = _listed(sig)
    if wrapped[0][1] is _P.VAR_POSITIONAL:
        return params
    name, kind = wrapped[0]
    if any(a is functools.Placeholder for a in args):
        kind = _P.POSITIONAL_ONLY
    return [(name, kind), *params]


def _parameters(obj: Any, depth: int) -> Parameters | None:
    if depth > _DEPTH_MAX or obj is MISSING or obj is _UNREADABLE:
        return None
    t = type(obj)
    if t is types.MethodType:
        return _drop_first(_parameters(obj.__func__, depth + 1))
    if issubclass(t, types.GenericAlias):
        # it takes anything itself, but forwards every read to its origin
        origin = obj.__origin__
        if issubclass(type(origin), type) and _library_class(origin):
            return _inspected(obj)
        return [("args", _P.VAR_POSITIONAL), ("kwargs", _P.VAR_KEYWORD)]
    if issubclass(t, type):
        return _class_parameters(obj, depth)
    if issubclass(t, functools.partialmethod):
        return _partialmethod(obj, depth)  # as found in a class's namespace
    if issubclass(t, _C_CALLABLES):
        return _c_parameters(obj, t)

    wrapped, given = _lookup(obj, "__wrapped__"), _lookup(obj, "__signature__")
    if wrapped is not MISSING and given is MISSING:
        return _parameters(wrapped, depth + 1)
    if given is not MISSING and given is not None:
        return _listed(given) if type(given) is inspect.Signature else None
    pm = _lookup(obj, "__partialmethod__")
    if pm is _UNREADABLE:
        return None
    if issubclass(type(pm), functools.partialmethod):
        return _partialmethod(pm, depth)
    if issubclass(t, functools.partial):
        func = _parameters(static_attr(obj, "func"), depth + 1)
        sig = _apply_partial(func, static_attr(obj, "args"), static_attr(obj, "keywords"))
        return None if sig is None else _listed(sig)
    if t is types.FunctionType:
        code = obj.__code__
        # a library may describe itself in text; a student's text would be evaluated
        if code.co_filename != "<student>" and "__text_signature__" in obj.__dict__:
            return _inspected(obj)
        return _from_code(code)
    if _library_object(t) or _course_library(t):
        return _inspected(obj)
    call = _class_attr(t, "__call__")  # an instance of a student's class
    if type(call) is not types.FunctionType:
        return None
    return _drop_first(_parameters(call, depth + 1))


def _course_library(t: type) -> bool:
    """A class of the libraries courses use. Some of their `__getattr__`s answer any name
    (`DataFrameGroupBy.plot`), and `inspect` is left to judge those as it always did."""
    module = declared_module(t)
    return module is not None and module.partition(".")[0] in _COURSE and not _students(t)


def _library_self(owner: Any) -> bool:
    """May `inspect` test what a C method is bound to (`isinstance` reads `__class__`)?"""
    t = type(owner)
    if owner is None or issubclass(t, types.ModuleType):
        return True
    if issubclass(t, type):
        return not _students(owner) and not _students(t)
    return _library_object(t)


def _c_parameters(fn: Any, t: type) -> Parameters | None:
    # an unbound descriptor has no `__self__`; on a builtin it is a plain C member
    owner = None if issubclass(t, _DESCRIPTORS) else fn.__self__
    if _library_self(owner):
        return _inspected(fn)
    # bound to a student's object: read the same method off the class that defines it in C
    name = fn.__name__
    if t is types.MethodWrapperType:
        classes: tuple[type, ...] = (fn.__objclass__,)
    elif issubclass(type(owner), type):
        classes = (*mro_of(owner), *mro_of(type(owner)))  # a classmethod, or type's own
    else:
        classes = mro_of(type(owner))
    for klass in classes:
        found = namespace_of(klass).get(name)
        if issubclass(type(found), _DESCRIPTORS):
            return _drop_first(_inspected(found))
    return None


def _student_function(value: Any) -> bool:
    if type(value) is staticmethod or type(value) is classmethod:
        value = value.__func__
    return type(value) is types.FunctionType and value.__code__.co_filename == "<student>"


def _library_class(cls: type) -> bool:
    """Is all that `inspect` reads of this class, and of its metaclass, a library's?"""
    for klass in (*mro_of(cls), *mro_of(type(cls))):
        if klass is object or klass is type:
            continue
        if written_by_student(klass):
            return False
        ns = namespace_of(klass)
        # a student may have patched a library class
        if any(_student_function(ns.get(n)) for n in ("__init__", "__new__", "__call__")):
            return False
    return True


def _defined(value: Any) -> Any:
    """`inspect`'s "user-defined method": the Python-level one behind a class entry, or None."""
    if type(value) is staticmethod or type(value) is classmethod:
        value = value.__func__
    return None if value is MISSING or issubclass(type(value), _C_CALLABLES) else value


def _meta_signature(meta: type, cls: type) -> inspect.Signature | None:
    """A library metaclass may compute one (`Enum`'s does); the student's are excluded by now."""
    for klass in mro_of(meta):
        if klass is not type and klass is not object and "__signature__" in namespace_of(klass):
            descr = namespace_of(klass)["__signature__"]
            get = _class_attr(type(descr), "__get__")
            given = descr if get is MISSING else descr.__get__(cls, meta)
            return given if type(given) is inspect.Signature else None
    return None


def _bound_entry(raw: Any, depth: int) -> Parameters | None:
    """The parameters `inspect` gives a class's `__init__` or metaclass's `__call__` entry:
    it binds the entry first, which drops a parameter only where the entry binds."""
    kind = type(raw)
    wrapper = kind is staticmethod or kind is classmethod
    params = _parameters(raw.__func__ if wrapper else raw, depth + 1)
    if kind is types.FunctionType or kind is classmethod:
        return _drop_first(params)
    if issubclass(kind, (functools.partial, functools.partialmethod)):
        return _drop_first(params)  # both bind (`partial` does since 3.14)
    if kind is staticmethod or _class_attr(kind, "__get__") is MISSING:
        return params  # a class or another callable object: it stays as it is
    return None


def _class_parameters(cls: type, depth: int) -> Parameters | None:
    if _library_class(cls):
        return _inspected(cls)
    meta = type(cls)
    for klass in _students(meta):
        ns = namespace_of(klass)
        # every class body holds `__module__` and `__qualname__` strings
        if any(hook in ns and type(ns[hook]) is not str for hook in _META_HOOKS):
            return None
    given = _meta_signature(meta, cls)
    if given is not None:
        return _listed(given)
    for klass in mro_of(cls):
        ns = namespace_of(klass)
        if "__signature__" in ns:
            given = ns["__signature__"]
            if type(given) is inspect.Signature:
                return _listed(given)
            if given is not None:
                return None
            break
    for klass in mro_of(meta):
        if klass is not type and klass is not object and "__call__" in namespace_of(klass):
            call = namespace_of(klass)["__call__"]
            if _defined(call) is None:
                break
            return _bound_entry(call, depth)

    raw_new, raw_init = _class_attr(cls, "__new__"), _class_attr(cls, "__init__")
    new, init = _defined(raw_new), _defined(raw_init)
    for klass in mro_of(cls):
        ns = namespace_of(klass)
        if new is not None and "__new__" in ns:
            # `inspect` drops the class parameter itself, after a `classmethod` has bound one
            params = _drop_first(_parameters(new, depth + 1))
            return _drop_first(params) if type(raw_new) is classmethod else params
        if init is not None and "__init__" in ns:
            return _bound_entry(raw_init, depth)

    for klass in mro_of(cls)[:-1]:
        # a student's `__text_signature__` comes from a docstring and would be evaluated
        if not written_by_student(klass) and _TYPE["__text_signature__"].__get__(klass):
            return _inspected(klass)
    plain = all(_class_attr(cls, n) is namespace_of(object)[n] for n in ("__init__", "__new__"))
    return [] if plain else None
