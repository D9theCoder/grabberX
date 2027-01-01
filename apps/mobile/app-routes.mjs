/**
 * The app's real screens in expo-router's own reducers, without drawing any: where a push or a Back leads. The router's
 * inner modules are loaded by path, so an update of expo-router may move them; the tests then fail to load, not to notice.
 */
import { readdirSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";



const APP = fileURLToPath(new URL("./src/app", import.meta.url));
const TABS_LAYOUT = "./(tabs)/_layout.tsx";
const STUBS = {
  "react-native": { Platform: { OS: "android", select: (of) => of.android ?? of.native ?? of.default }, StyleSheet: { create: (styles) => styles } },
  "expo-constants": { __esModule: true, default: { expoConfig: {} }, ExecutionEnvironment: {} },
  "expo-linking": {},
  expo: {},
  "expo-modules-core": {},
};

function loadRouter() {
  const require = createRequire(import.meta.url);
  const load = Module._load;
  Module._load = function (id, ...rest) {
    return id in STUBS ? STUBS[id] : load.call(this, id, ...rest);
  };
  try {
    const inner = (path) => require(`expo-router/build/${path}`);
    return {
      ...inner("getRoutes"),
      ...inner("getLinkingConfig"),
      ...inner("fork/getStateFromPath"),
      ...inner("global-state/getNavigationAction"),
      ...inner("global-state/reduceNavigationTree"),
      ...inner("global-state/createSeededNavigationState"),
      ...inner("react-navigation/routers/index.js"),
    };
  } finally {
    Module._load = load;
  }
}

/** One running app: its screens as they lie on each other, moved by the same calls the app makes. */
export function openApp() {
  const lib = loadRouter();
  const files = readdirSync(APP, { recursive: true }).map((file) => `./${file.replaceAll("\\", "/")}`).filter((file) => file.endsWith(".tsx"));
  // Every tab's stack has `initialRouteName: "index"`; the first tab is the Library.
  const settings = (file) => (file.endsWith("/_layout.tsx") && file !== "./_layout.tsx" && file !== TABS_LAYOUT ? { anchor: "index" } : {});
  const context = Object.assign((file) => ({ default: () => null, unstable_settings: settings(file) }), { keys: () => files, resolve: (id) => id, id: "app" });
  const root = lib.getRoutes(context, { skipGenerated: true, ignoreEntryPoints: true });
  const linking = { config: lib.getNavigationConfig(root, false, { sitemap: false, notFound: false }), getStateFromPath: lib.getStateFromPath };

  let state = lib.createSeededRootState(undefined, root);

  const typeOf = (node) => (node?.contextKey === TABS_LAYOUT ? "tab" : "stack");
  const registry = () => {
    const entries = new Map();
    const visit = (at, node) => {
      const type = typeOf(node);
      const router = type === "tab" ? lib.TabRouter({}) : lib.StackRouter({});
      const { routeNames } = at;
      entries.set(at.key, {
        type,
        reduce: (current, action) => router.getStateForAction(current, action, { routeNames, routeGetIdList: {} }),
        shouldActionChangeFocus: router.shouldActionChangeFocus,
        isRejectedNavigation: () => false,
        getStateForRouteFocus: router.getStateForRouteFocus,
        getRouteId: () => undefined,
        routeNode: node ?? undefined,
      });
      for (const route of at.routes) {
        const child = node ? node.children.find(({ route: name }) => name === route.name) : root;
        if (route.state && child) visit(route.state, child);
      }
    };
    visit(state, null);
    return entries;
  };

  const run = (action) => {
    const entries = registry();
    const tree = lib.indexNavigationTree(state);
    const done = lib.reduceNavigationTree(action, entries, { origin: lib.resolveOrigin(tree.rootNode, tree.nodes, entries, undefined), tree });
    if (done.handled) state = lib.completeNavigationState(done.nextState, root);
    return done.handled;
  };

  const go = (event) => (href, options = {}) => {
    const path = typeof href === "string" ? href : href.pathname.replace(/\[(\w+)\]/g, (_, name) => encodeURIComponent(href.params?.[name] ?? ""));
    const answer = lib.getNavigateAction(path, options, { linking, routeNode: root, registry: registry() }, event, options.withAnchor, undefined, undefined, state);
    if (answer.status !== "action") throw new Error(`${path}: ${answer.status}`);
    run(answer.action);
  };

  /** What `useNavigation()` gives a screen in front, as far as the app asks it where it is. */
  const navigation = () => {
    const chain = [];
    for (let at = state; at; at = at.routes[at.index]?.state) chain.push(at);
    const at = (depth) =>
      depth < 0 ? undefined : { getState: () => ({ ...chain[depth], type: chain[depth].type ?? (chain[depth].routes.some(({ name }) => name === "(library)") ? "tab" : "stack") }), getParent: () => at(depth - 1) };
    return at(chain.length - 1);
  };

  return {
    push: go("PUSH"),
    navigate: go("NAVIGATE"),
    dismissTo: go("POP_TO"),
    replace: go("REPLACE"),
    /** Back to the first screen of the stack in front, as `router.dismissAll` does. */
    dismissAll: () => run({ type: "POP_TO_TOP" }),
    /** A press on a tab in the bar. */
    tab: (name) => run({ type: "JUMP_TO", payload: { name } }),
    /** The header's way back, Android's Back button and the back gesture: all three are this one action. */
    back: () => run({ type: "GO_BACK" }),
    navigation,
    /** Every screen that is there, each with its own key: a screen made anew has lost its scroll position. */
    get state() {
      return state;
    },
    /** The names on the way to the screen in front, the tab among them. */
    get front() {
      const names = [];
      for (let at = state; at; at = at.routes[at.index]?.state) names.push(at.routes[at.index].name);
      return names;
    },
  };
}
