import { expect, it } from "vitest";
import { traceSources } from "./flow-code.js";

/** A login that `redux-persist` keeps in the browser, as many blogs of students have it. */
const app = (reducer: string) =>
  traceSources({
    "web/package.json": JSON.stringify({
      name: "web",
      dependencies: { react: "19", "react-dom": "19", "react-router-dom": "7" },
    }),
    "web/src/store.js": `import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { persistReducer, persistStore, persistCombineReducers } from "redux-persist";
import storage from "redux-persist/lib/storage";
import user from "./user";
export const store = configureStore({ reducer: ${reducer} });
export const persistor = persistStore(store);`,
    "web/src/user.js": `import { createSlice } from "@reduxjs/toolkit";
const slice = createSlice({ name: "user", initialState: { currentUser: null },
  reducers: { signedIn: (state, action) => { state.currentUser = action.payload; } } });
export const { signedIn } = slice.actions;
export default slice.reducer;`,
    "web/src/main.jsx": `import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { PersistGate } from "redux-persist/integration/react";
import { store, persistor } from "./store";
import App from "./App";
createRoot(document.getElementById("root")).render(
  <PersistGate loading={null} persistor={persistor}><Provider store={store}><App /></Provider></PersistGate>);`,
    "web/src/App.jsx": `import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router-dom";
import { signedIn } from "./user";
function Login() {
  const dispatch = useDispatch();
  const send = async () => { const res = await fetch("/api/login", { method: "POST" }); dispatch(signedIn(await res.json())); };
  return <button onClick={send}>Sign in</button>;
}
function Private() {
  const { currentUser } = useSelector((state) => state.user);
  return currentUser ? <Outlet /> : <Navigate to="/login" />;
}
function Orders() {
  const { currentUser } = useSelector((state) => state.user);
  useEffect(() => { if (currentUser) fetch("/api/orders"); }, [currentUser]);
  return <p>Orders</p>;
}
export default function App() {
  return <BrowserRouter><Routes><Route path="/login" element={<Login />} />
    <Route element={<Private />}><Route path="/orders" element={<Orders />} /></Route></Routes></BrowserRouter>;
}`,
  });

it.each([
  `persistReducer({ key: "root", storage }, combineReducers({ user }))`,
  `persistCombineReducers({ key: "root", storage }, { user })`,
  `{ user: persistReducer({ key: "user", storage }, user) }`,
])("is known to the pages: %s", (reducer) => {
  const { pages, flows } = app(reducer);
  expect(pages.map(({ path, lock }) => [path, lock.login])).toEqual([
    ["/login", "not_required"],
    ["/orders", "required"],
  ]);
  const orders = flows.find(({ targets }) => targets[0]?.path === "/api/orders");
  expect(orders?.starts.map(({ page }) => pages.find(({ key }) => key === page)?.path)).toEqual([
    "/orders",
  ]);
});
