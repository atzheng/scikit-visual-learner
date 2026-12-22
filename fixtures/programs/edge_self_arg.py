# Exercises: a method that takes its own owner as an argument, alone and in a longer line.
# Expected: the method gets a box of its own with the owner wired to it; nothing is drawn twice.
import numpy as np
import pandas as pd

df = pd.DataFrame({"a": [1, 2, 3]})
total = df.add(df)
s = df["a"]
c = s.corr(s)
a = np.arange(3)
d = a.dot(a)
m = df.merge(df, on="a")
twice = df.add(df).add(df)
