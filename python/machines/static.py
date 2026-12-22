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

import inspect
import sys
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
    "signature_of",
    "static_attr",
    "type_name",
    "type_qualname",
    "written_by_student",
]

MISSING: Any = object()

_TYPE = type.__dict__
_C_DESCRIPTORS = (types.GetSetDescriptorType, types.MemberDescriptorType)
_PLAIN = (types.FunctionType, types.BuiltinFunctionType)  # no hook of theirs can be a student's
_C_CALLABLES = (
    types.BuiltinFunctionType,
    types.MethodDescriptorType,
    types.WrapperDescriptorType,
    types.MethodWrapperType,
    types.ClassMethodDescriptorType,
)
# what `inspect.signature` reads from a class and, through attribute lookup, its metaclass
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
_CHAIN_MAX = 8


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


def static_attr(obj: Any, name: str) -> Any:
    """What `obj.name` holds, or MISSING when reading it would take running code to find out."""
    t = type(obj)
    while t is types.MethodType:  # a bound method forwards reads to its function
        obj = obj.__func__
        t = type(obj)
    if t is types.FunctionType or t is types.BuiltinFunctionType:
        return getattr(obj, name, MISSING)
    if t is types.GenericAlias:
        return static_attr(obj.__origin__, name)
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


# -- signatures ------------------------------------------------------------------------------


def _students(cls: type) -> list[type]:
    """The classes in an MRO that a student may have written."""
    return [k for k in mro_of(cls) if written_by_student(k)]


def _inert(value: Any) -> bool:
    """A `__signature__` or `__text_signature__` that `inspect` can take as it is."""
    t = type(value)
    return t is type(None) or t is str or t is inspect.Signature


def _readable(obj: Any) -> bool:
    """Can `inspect.signature` look at this one link of a callable without running student code?"""
    t = type(obj)
    if t is types.MethodType or t is types.FunctionType:
        attrs = obj.__dict__ if t is types.FunctionType else {}
        return "__signature__" not in attrs or _inert(attrs["__signature__"])
    if issubclass(t, _C_CALLABLES):
        return True
    if issubclass(t, type):
        for meta in _students(t):
            ns = namespace_of(meta)
            if any(h in ns for h in _META_HOOKS):
                return False
            if "__call__" in ns and type(ns["__call__"]) is not types.FunctionType:
                return False
        for klass in _students(obj):
            ns = namespace_of(klass)
            if "__wrapped__" in ns:
                return False
            for name in ("__signature__", "__text_signature__"):
                if name in ns and not _inert(ns[name]):
                    return False
            for name in ("__new__", "__init__"):
                if name in ns:
                    fn = ns[name]
                    if type(fn) is staticmethod:
                        fn = fn.__func__
                    if not issubclass(type(fn), (*_PLAIN, types.WrapperDescriptorType)):
                        return False
        return True
    # an instance: every lookup on a student's can run their code
    if _students(t) or _students(type(t)):
        return False
    attrs = instance_dict(obj)
    return attrs is None or _inert(dict.get(attrs, "__signature__"))


def _signature_target(fn: Any) -> Any:
    """What to hand `inspect.signature` for `fn`, or MISSING if it cannot be read safely.

    `inspect` follows `__wrapped__`, a method's function and a partial's function, so each of
    those must be readable too. A student's wrapper object around something readable is skipped:
    `inspect` would have taken the wrapped signature anyway.
    """
    start = link = fn
    bound = False  # past a method or partial, skipping a link would shift the parameters
    for _ in range(_CHAIN_MAX):
        t = type(link)
        functools = sys.modules.get("functools")
        if not _readable(link):
            link = static_attr(link, "__wrapped__")
            if bound or link is MISSING:
                return MISSING
            start = link
        elif t is types.MethodType:
            bound, link = True, link.__func__
        elif functools is not None and t is functools.partial:
            bound, link = True, link.func
        else:
            link = static_attr(link, "__wrapped__")
            if link is MISSING:
                return start
    return MISSING


def signature_of(fn: Any) -> inspect.Signature | None:
    """`inspect.signature(fn)` where that runs no student code, else None."""
    target = _signature_target(fn)
    if target is MISSING:
        return None
    try:
        # annotations are lazy: asking for their values would evaluate the student's
        return inspect.signature(target, annotation_format=Format.STRING)
    except Exception:
        return None
