import { describe, expect, it } from "vitest";
import { traceApp } from "./flow-code.js";

/** Requests that looked as if no page sent them: the page was there, behind a common pattern. */

/** `/api/orders < /orders, button "click"`, and who may open each page. */
function found(web: Record<string, string> | string) {
  const { pages, flows } = traceApp(web);
  const pathOf = (key: string | null) => pages.find((page) => page.key === key)?.path ?? "shared";
  const all: [string, string[]][] = flows.map(({ targets, starts }) => [
    targets[0]?.path ?? "",
    starts.map(({ page, trigger }) => `${pathOf(page)} ${trigger}`),
  ]);
  return {
    pages: pages.map(({ path, name, lock }) => `${path} ${name} ${lock.login}`),
    starts: Object.fromEntries(all),
  };
}

const ROUTER = `import { useEffect, useState } from "react";
import axios from "axios";
import { BrowserRouter, Navigate, Redirect, Route, Routes, Switch, withRouter } from "react-router-dom";`;

describe("what a store keeps", () => {
  const app = (body: string) => ({
    "store.js": `import { combineReducers, configureStore, createSlice } from "@reduxjs/toolkit";
const slice = createSlice({ name: "auth", initialState: { user: null, loading: true }, reducers: {
  login: (state, action) => { state.user = action.payload; },
  ready: (state) => { state.loading = false; } } });
export const { login, ready } = slice.actions;
export const store = configureStore({ reducer: combineReducers({ auth: slice.reducer }) });`,
    "App.jsx": `${ROUTER}
import { Provider, useDispatch, useSelector } from "react-redux";
import { login, ready, store } from "./store";
const Orders = () => <button onClick={() => axios.get("/api/orders")}>More</button>;
const Login = () => <button onClick={() => axios.post("/api/login")}>Sign in</button>;
const Inner = () => {
  const dispatch = useDispatch();
  const { user, loading } = useSelector((state) => state.auth);
  const load = async () => { ${body} };
  useEffect(() => { load(); }, []);
  if (loading) return <p>Wait</p>;
  return user ? <Orders /> : <Login />;
};
export default function App() { return <Provider store={store}><Inner /></Provider>; }`,
  });

  it.each([
    `try { const { data } = await axios.get("/api/me"); dispatch(login(data)); dispatch(ready()); } catch (error) { dispatch(ready()); }`,
    `try { const { data } = await axios.get("/api/me"); if (data.user) dispatch(login(data.user)); dispatch(ready()); } catch (error) { dispatch(ready()); }`,
    `if (localStorage.getItem("token")) { const { data } = await axios.get("/api/me"); dispatch(login(data)); dispatch(ready()); } else dispatch(ready());`,
  ])("is not lost when two ways come together: %s", (body) => {
    expect(found(app(body)).starts).toEqual({
      "/api/me": ["/ load"],
      "/api/orders": ["/ click"],
      "/api/login": ["/ click"],
    });
  });

  const STORE = `(set, get) => ({ user: null, login: async () => { const { data } = await axios.post("/api/login"); set({ user: data }); } })`;
  it.each([
    `create(${STORE})`,
    `create(persist(${STORE}, { name: "auth" }))`,
    `create()(devtools(persist(${STORE}, { name: "auth", partialize: (state) => ({ user: state.user }) })))`,
    `create(combine({ user: null }, (set) => ({ login: async () => { const { data } = await axios.post("/api/login"); set({ user: data }); } })))`,
  ])("is known with everything that zustand wraps around it: %s", (store) => {
    const { pages, starts } = found({
      "store.js": `import { create } from "zustand";
import { combine, devtools, persist } from "zustand/middleware";
import axios from "axios";
export const useAuth = ${store};`,
      "App.jsx": `${ROUTER}
import { useAuth } from "./store";
const Login = () => { const { login } = useAuth(); return <button onClick={login}>Sign in</button>; };
const Feed = () => <button onClick={() => axios.get("/api/feed")}>More</button>;
const Guard = ({ children }) => { const user = useAuth((state) => state.user); return user ? children : <Navigate to="/login" />; };
export default function App() {
  return <BrowserRouter><Routes><Route path="/login" element={<Login />} />
    <Route path="/feed" element={<Guard><Feed /></Guard>} /></Routes></BrowserRouter>;
}`,
    });
    expect(pages).toEqual(["/login Login not_required", "/feed Feed required"]);
    expect(starts).toEqual({ "/api/login": ["/login click"], "/api/feed": ["/feed click"] });
  });
});

describe("the routes of older apps", () => {
  const app = (guard: string, routes: string) => `${ROUTER}
const Orders = ({ match, history }) => {
  const { id } = match.params;
  useEffect(() => { if (id) axios.get("/api/orders/" + id); }, [id]);
  return <button onClick={() => history.push("/login")}>Leave</button>;
};
const Login = () => <p>Sign in</p>;
${guard}
export default function App() {
  return <BrowserRouter><Switch><Route exact path="/login" component={Login} />${routes}</Switch></BrowserRouter>;
}`;
  const TOKEN = `localStorage.token ? <Page {...props} /> : <Redirect to="/login" />`;
  const OPEN = "/orders/:id Orders not_required";
  const LOCKED = "/orders/:id Orders required";

  it.each([
    ["", `<Route path="/orders/:id" component={Orders} />`, OPEN],
    ["", `<Route path="/orders/:id" render={(props) => <Orders {...props} />} />`, OPEN],
    [
      `const Private = ({ component: Page, ...rest }) => <Route {...rest} render={(props) => ${TOKEN}} />;`,
      `<Private path="/orders/:id" component={Orders} />`,
      LOCKED,
    ],
    [
      `const Private = ({ component: Page, ...rest }) => <Route {...rest} render={(props) => <Page {...props} />} />;`,
      `<Private path="/orders/:id" component={Orders} />`,
      OPEN,
    ],
    [
      `const Private = ({ children, ...rest }) => <Route {...rest} render={() => localStorage.token ? children : <Redirect to="/login" />} />;
const Inner = withRouter(Orders);`,
      `<Private path="/orders/:id"><Inner /></Private>`,
      LOCKED,
    ],
  ])("show their page: %s %s", (guard, routes, page) => {
    const { pages, starts } = found(app(guard, routes));
    expect(pages).toEqual(["/login Login not_required", page]);
    expect(starts).toEqual({ "/api/orders/…": ["/orders/:id load"] });
  });

  it("can be connected to a store, with values for what nobody gives", () => {
    const { pages, starts } = found(`${ROUTER}
import { Provider, connect } from "react-redux";
import { applyMiddleware, combineReducers, createStore } from "redux";
import thunk from "redux-thunk";
const auth = (state = { ok: null, loading: true }, { type }) => {
  switch (type) { case "IN": return { ...state, ok: true, loading: false }; case "OUT": return { ...state, ok: false, loading: false }; default: return state; }
};
const store = createStore(combineReducers({ auth }), {}, applyMiddleware(thunk));
const check = () => async (dispatch) => { try { await axios.get("/api/auth"); dispatch({ type: "IN" }); } catch (error) { dispatch({ type: "OUT" }); } };
const like = (id) => async () => { await axios.put("/api/like/" + id); };
const Item = ({ like, showActions }) => <div>{showActions && <button onClick={() => like(1)}>Like</button>}</div>;
Item.defaultProps = { showActions: true };
const Posts = connect(null, { like })(Item);
const Private = connect((state) => ({ auth: state.auth }))(({ component: Page, auth: { ok, loading }, ...rest }) => (
  <Route {...rest} render={(props) => !ok && !loading ? <Redirect to="/login" /> : <Page {...props} />} />));
const Login = () => <p>Sign in</p>;
export default function App() {
  useEffect(() => { store.dispatch(check()); }, []);
  return <Provider store={store}><BrowserRouter><Switch><Route exact path="/login" component={Login} />
    <Private exact path="/posts" component={Posts} /></Switch></BrowserRouter></Provider>;
}`);
    expect(pages).toEqual(["/login Login not_required", "/posts Item required"]);
    expect(starts["/api/like/1"]).toEqual(["/posts click"]);
  });
});

describe("what waits for a file", () => {
  const app = (code: string) =>
    found(`import axios from "axios";
export default function App() {
  const pick = (event) => { const file = event.target.files[0]; ${code} };
  return <input type="file" onChange={pick} />;
}`).starts;
  const send = `async () => { await axios.put("/api/photo", {}); }`;

  it.each([
    `const reader = new FileReader(); reader.onload = ${send}; reader.readAsDataURL(file);`,
    `const reader = new FileReader(); reader.readAsDataURL(file); reader.onload = ${send};`,
    `const reader = new FileReader(); reader.readAsDataURL(file); reader.onloadend = ${send};`,
    `const image = new Image(); image.onload = ${send}; image.src = URL.createObjectURL(file);`,
  ])("runs whenever it was set: %s", (code) => {
    expect(app(code)).toEqual({ "/api/photo": ["/ change"] });
  });

  it("never runs if nothing is read", () => {
    expect(app(`const reader = new FileReader(); reader.onload = ${send};`)).toEqual({
      "/api/photo": [],
    });
  });
});

describe("many parts on one page", () => {
  const menu = (count: number) => {
    const all = Array.from({ length: count }, (_, at) => at);
    const { starts } = found(`import { useEffect, useState } from "react";
import axios from "axios";
${all.map((at) => `const Part${at} = () => { useEffect(() => { axios.get("/api/${at}"); }, []); return <p>x</p>; };`).join("\n")}
const ITEMS = [${all.map((at) => `{ id: "t${at}", component: Part${at} }`).join()}];
export default function App() {
  const [tab, setTab] = useState(null);
  const Part = ITEMS.find((item) => item.id === tab)?.component;
  return <div>{ITEMS.map((item) => <button key={item.id} onClick={() => setTab(item.id)}>{item.id}</button>)}{Part && <Part />}</div>;
}`);
    return Object.values(starts).filter((one) => one.length > 0).length;
  };

  it("are all followed in a menu", () => {
    expect(menu(3)).toBe(3);
    expect(menu(11)).toBe(11);
    // There is a limit, and then the first ones are still there.
    expect(menu(16)).toBeGreaterThan(9);
  });

  it("are all followed step by step", () => {
    const { starts } = found(`import { useState } from "react";
import axios from "axios";
export default function App() {
  const [isOpen, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const next = async () => {
    if (step === 0) { await axios.post("/api/0"); setStep(step + 1); }
    else if (step === 1) { await axios.post("/api/1"); setStep(step + 1); }
    else if (step === 2) { await axios.post("/api/2"); setStep(step + 1); }
    else if (step === 3) { await axios.post("/api/3"); }
  };
  return <>{isOpen && <button onClick={next}>Next</button>}<button onClick={() => setOpen(true)}>Open</button></>;
}`);
    expect(Object.values(starts)).toEqual(Array.from({ length: 4 }, () => ["/ click"]));
  });
});
