const config = require("./runtimeConfig");
const session = require("./session");

function request(path, data = {}) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${config.localApiBaseUrl}${path}`,
      method: "POST",
      data,
      header: {
        "content-type": "application/json",
        Authorization: `Bearer ${(session.getSession() || {}).adminSessionToken || (session.getSession() || {}).token || ""}`
      },
      success: (res) => {
        const result = res && res.data;
        if (!result || result.ok !== true) {
          const error = new Error((result && result.message) || "本地测试服务调用失败");
          error.code = (result && result.code) || "LOCAL_API_FAILED";
          reject(error);
          return;
        }
        resolve(result);
      },
      fail: reject
    });
  });
}

module.exports = { request };
