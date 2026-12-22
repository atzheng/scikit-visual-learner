# Exercises: a nested call line, Pipeline([("scaler", StandardScaler()), ("svc", SVC())]).
# Expected: StandardScaler() and SVC() feed the temporary list, the list feeds Pipeline;
# the stage reads left to right.
import pandas as pd
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC

df = pd.read_csv("listings.csv").dropna()
X = df[["beds", "baths", "sqft"]]
y = df["price"] > df["price"].median()
pipe = Pipeline([("scaler", StandardScaler()), ("svc", SVC())])
pipe.fit(X, y)
print(pipe.score(X, y) > 0.5)
