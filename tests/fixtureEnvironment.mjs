import { isAbsolute, join } from "node:path";

// Test processes must opt into one literal loopback origin and a disposable home.
// Keep this helper outside src: it changes test isolation, not product networking.
export function fixtureEndpoints(origin) {
  const url = new URL(origin);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("A fixture requires an explicit http://127.0.0.1:<port> origin");
  }
  return {
    apiUrl: `${url.origin}/api/dataset`,
    ssoUserInfoUrl: `${url.origin}/api/sso/user/info/current`,
  };
}

export function fixtureEnvironment(origin, home, parent = process.env) {
  const endpoints = fixtureEndpoints(origin);
  if (!isAbsolute(home)) throw new Error("A fixture requires an absolute disposable home");
  const env = {};
  for (const name of ["PATH", "SystemRoot", "WINDIR", "PATHEXT", "COMSPEC", "PROCESSOR_ARCHITECTURE"]) {
    if (typeof parent[name] === "string") env[name] = parent[name];
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    TMPDIR: home,
    TMP: home,
    TEMP: home,
    HIQ_EDITOR_TOKEN: "synthetic-token",
    HIQ_EDITOR_API_KEY: "",
    HIQ_EDITOR_API_URL: endpoints.apiUrl,
    HIQ_EDITOR_SSO_USER_INFO_URL: endpoints.ssoUserInfoUrl,
    HIQ_EDITOR_OAUTH_URL: `${new URL(origin).origin}/api/cortex/oauth`,
    HIQ_NO_TELEMETRY: "1",
  };
}
