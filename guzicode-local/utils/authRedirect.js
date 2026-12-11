const ALLOWED_REDIRECT_PATHS = [
  "/user/pages/goods/detail/detail"
];

function safeDecode(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.startsWith("/")) return text;
  try {
    return decodeURIComponent(text);
  } catch (error) {
    return text;
  }
}

function normalizeAuthRedirect(value) {
  const decoded = safeDecode(value);
  if (!decoded.startsWith("/") || decoded.startsWith("//")) return "";
  const path = decoded.split("?")[0];
  return ALLOWED_REDIRECT_PATHS.includes(path) ? decoded : "";
}

function withAuthRedirect(path, redirectUrl) {
  const redirect = normalizeAuthRedirect(redirectUrl);
  if (!redirect) return path;
  const separator = String(path || "").includes("?") ? "&" : "?";
  return `${path}${separator}redirect=${encodeURIComponent(redirect)}`;
}

function getPostLoginUrl(role, redirectUrl, getHomePathByRole) {
  if (role !== "admin") {
    const redirect = normalizeAuthRedirect(redirectUrl);
    if (redirect) return redirect;
  }
  return getHomePathByRole(role);
}

module.exports = {
  getPostLoginUrl,
  normalizeAuthRedirect,
  withAuthRedirect
};
