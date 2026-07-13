const { buildShareAppMessage, buildShareTimeline, enableShareMenus } = require("./utils/share");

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
