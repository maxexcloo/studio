/** "Chrome on Linux" from a user agent, or "Studio on iPhone" from the native app's, as Studio names push devices and sessions. */
export function deviceName(ua = navigator.userAgent) {
  const browser = ua.startsWith("Studio/")
    ? "Studio"
    : /Edg\//.test(ua)
      ? "Edge"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "This Browser";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : "Linux";
  return `${browser} on ${os}`;
}
