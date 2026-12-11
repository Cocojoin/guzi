const { buildShareAppMessage, buildShareTimeline, enableShareMenus } = require("./utils/share");
const runtimeConfig = require("./utils/runtimeConfig");

const originalPage = Page;

Page = function registerPage(pageOptions = {}) {
  const options = { ...pageOptions };
  const originalOnLoad = options.onLoad;
  const originalOnShow = options.onShow;

  options.onLoad = function onLoad(...args) {
    enableShareMenus();
    if (typeof originalOnLoad === "function") {
      return originalOnLoad.apply(this, args);
    }
    return undefined;
  };

  options.onShow = function onShow(...args) {
    enableShareMenus();
    if (typeof originalOnShow === "function") {
      return originalOnShow.apply(this, args);
    }
    return undefined;
  };

  if (typeof options.onShareAppMessage !== "function") {
    options.onShareAppMessage = function onShareAppMessage() {
      return buildShareAppMessage({
        title: this && this.data && this.data.navigationBarTitleText
          ? this.data.navigationBarTitleText
          : "谷圈星社"
      });
    };
  }

  if (typeof options.onShareTimeline !== "function") {
    options.onShareTimeline = function onShareTimeline() {
      return buildShareTimeline({
        title: this && this.data && this.data.navigationBarTitleText
          ? this.data.navigationBarTitleText
          : "谷圈星社"
      });
    };
  }

  return originalPage(options);
};

App({
  onLaunch() {
    if (runtimeConfig.mode === "local") {
      // Local business data stays on the local API.  Cloud storage is opened
      // read-only so existing cloud:// product images can still be previewed.
      // Upload helpers explicitly refuse writes while local mode is enabled.
      if (wx.cloud) {
        wx.cloud.init({ env: "guzi-8gt2kfqe58854187", traceUser: true });
        console.warn("当前运行在本地测试模式：业务数据使用本地服务，云存储仅用于读取已有图片");
      } else {
        console.warn("当前运行在本地测试模式，不会连接线上云环境");
      }
      return;
    }
    if (!wx.cloud) {
      console.error("当前基础库不支持云开发，请升级微信开发者工具或基础库");
      return;
    }

    wx.cloud.init({
      env: "guzi-8gt2kfqe58854187",
      traceUser: true
    });
  }
});
