module.exports = {
  mode: "local",
  // The local test API runs on the same computer as WeChat DevTools.
  // Keep this on loopback so the simulator does not depend on the LAN IP.
  localApiBaseUrl: "http://127.0.0.1:8788/api"
};
