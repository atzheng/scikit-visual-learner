"""svl-l6f: how a student function behind a standard-library wrapper is recorded.

The table is what the recorder gave before it stopped running student code to decide (kind, name,
module, parameter labels), and must stay so.
"""

from __future__ import annotations

from typing import Any

from machines import runtime

PROGRAM = """\
import abc, asyncio, contextlib, dataclasses, enum, functools, io, operator

class Shape:
    @functools.singledispatchmethod
    def scale(self, a):
        return a
    @functools.singledispatchmethod
    @classmethod
    def cscale(cls, a):
        return a
    @functools.singledispatchmethod
    @staticmethod
    def sscale(a):
        return a
    @scale.register
    def _(self, a: str):
        return a
    @functools.lru_cache
    def cached(self, a):
        return a
    @functools.cache
    def cached2(self, a):
        return a
    def base(self, a, b):
        return a
    part = functools.partialmethod(base, 1)
    @functools.cached_property
    def prop(self):
        return lambda q: q
    @classmethod
    @functools.lru_cache
    def ccached(cls, a):
        return a

s = Shape()
s.scale(1); Shape.scale(s, 1); s.scale("a"); Shape.scale
s.cscale(1); Shape.cscale(1); s.sscale(1); Shape.sscale(1)
s.cached(1); Shape.cached(s, 2); s.cached2(1); s.part(2); Shape.part(s, 2); s.prop(1); s.ccached(1)

def f(a, b=1):
    return a
functools.lru_cache(f)(1)
functools.lru_cache(maxsize=2)(f)(1)
functools.cache(f)(1)
functools.partial(f, 1)(2)
functools.wraps(f)(lambda *a: f(*a))(1)
functools.update_wrapper(lambda *a: 1, f)(1)
single = functools.singledispatch(f)
single(1)
sorted([2, 1], key=functools.cmp_to_key(f))
key = functools.cmp_to_key(f)
key(1)
functools.reduce(f, [1, 2])

@functools.total_ordering
class Ordered:
    def __init__(self, v):
        self.v = v
    def __eq__(self, o):
        return self.v == o.v
    def __lt__(self, o):
        return self.v < o.v
o = Ordered(1); o.__ge__(o); o.__gt__(o)

@contextlib.contextmanager
def ctx(a, b=2):
    yield a

with ctx(1) as v:
    pass
m = ctx(1)

@ctx(3)
def under(x):
    return x
under(1)

class Deco(contextlib.ContextDecorator):
    def __init__(self, n=0):
        self.n = n
    def __enter__(self):
        return self
    def __exit__(self, *a):
        return False

@Deco()
def decorated(x, y=0):
    return x
decorated(1)
d = Deco(); d.__enter__()

@contextlib.asynccontextmanager
async def actx(a):
    yield a
am = actx(1)
with contextlib.suppress(KeyError):
    pass
with contextlib.closing(io.StringIO()):
    pass
with contextlib.redirect_stdout(io.StringIO()):
    pass
contextlib.nullcontext(1)

@dataclasses.dataclass
class P:
    x: int
    y: int = 0
    z: list = dataclasses.field(default_factory=list)
    def m(self, q):
        return q
p = P(1); p.m(1); dataclasses.replace(p, x=2); dataclasses.asdict(p); p.__eq__(p); repr(p)

@dataclasses.dataclass(frozen=True, order=True, slots=True, kw_only=True)
class Q:
    x: int = 0
    def m(self, q):
        return q
Q(x=1).m(2)

class C(enum.Enum):
    A = 1
    def m(self, q):
        return q
    @classmethod
    def make(cls, v):
        return cls(v)
    @enum.property
    def fn(self):
        return f
    @functools.singledispatchmethod
    def sd(self, a):
        return a
C(1); C.A.m(1); C.make(1); C["A"]; C.A.fn(1); C.A.sd(2); enum.Enum("D", "x y")

class Flags(enum.IntFlag):
    R = 4
Flags(4).__or__(Flags.R)

class Base(abc.ABC):
    @abc.abstractmethod
    def go(self, a): ...
    @functools.singledispatchmethod
    @abc.abstractmethod
    def gosd(self, a): ...
    @classmethod
    @abc.abstractmethod
    def cgo(cls, a): ...
class Impl(Base):
    def go(self, a):
        return a
    def gosd(self, a):
        return a
    @classmethod
    def cgo(cls, a):
        return a
i = Impl(); i.go(1); i.gosd(1); Impl.cgo(1)
Base.register(Deco)

import numpy as np
from sklearn.base import BaseEstimator
class Est(BaseEstimator):
    @functools.singledispatchmethod
    def fit(self, X, y=None):
        return self
Est().fit(np.zeros(3))
"""

RECORDED = """\
constructor Shape __main__ []
student_function Shape.scale __main__ ['self']
student_function Shape.scale __main__ ['self', 'a']
student_function Shape.scale __main__ ['self']
student_function Shape.cscale __main__ ['cls']
student_function Shape.cscale __main__ ['cls']
student_function Shape.sscale __main__ ['a']
student_function Shape.sscale __main__ ['a']
method Shape.cached __main__ ['a']
student_function Shape.cached __main__ ['self', 'a']
method Shape.cached2 __main__ ['a']
student_function Shape.prop.<locals>.<lambda> __main__ ['q']
student_function Shape.ccached __main__ ['a']
student_function f __main__ ['a']
student_function f __main__ ['a']
student_function f __main__ ['a']
student_function f __main__ ['a']
student_function f __main__ ['a']
constructor Ordered __main__ ['v']
method Ordered.__ge__ functools ['other']
method Ordered.__gt__ functools ['other']
constructor Deco __main__ []
constructor Deco __main__ []
method Deco.__enter__ __main__ []
constructor P __main__ ['x']
method P.m __main__ ['q']
method P.__eq__ __main__ ['other']
constructor Q __main__ ['x']
method Q.m __main__ ['q']
constructor C __main__ ['values[0]']
method C.m __main__ ['q']
student_function C.make __main__ ['v']
student_function f __main__ ['a']
student_function C.sd __main__ ['self']
constructor Flags __main__ ['values[0]']
method Flags.__or__ enum ['self', 'other']
constructor Impl __main__ []
method Impl.go __main__ ['a']
method Impl.gosd __main__ ['a']
student_function Impl.cgo __main__ ['a']
constructor Est __main__ []
function zeros numpy ['shape']
student_function Est.fit __main__ ['self']
"""


def test_wrapped_student_functions_are_recorded_as_before() -> None:
    msgs: list[dict[str, Any]] = []
    runtime.run(PROGRAM, {}, msgs.append)
    assert msgs[-1]["status"] == "ok", msgs[-1].get("error")
    batches = [m for m in msgs if m["type"] == "batch"]
    events = {e["i"]: e for m in batches for e in m["events"]}
    rows = [
        f"{e['kind']} {e['name']} {e['module']} {[x['param'] for x in e['inputs']]}"
        for _, e in sorted(events.items())
        if e["kind"] not in ("expr", "import", "def")
    ]
    assert rows == RECORDED.splitlines()
    assert [d for m in batches for d in m["diagnostics"]] == []
