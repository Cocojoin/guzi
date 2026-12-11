const session = require("../../../../utils/session");
const usersRepository = require("../../../../utils/usersRepository");
const { debounce } = require("../../../../utils/debounce");

Page({
  data: {
    user: null,
    loading: true,
    binding: false
  },

  onLoad() {
    this.bindWechat = debounce(this.bindWechat.bind(this), 800);
    this.goPassword = debounce(this.goPassword.bind(this), 800);
  },

  async onShow() {
    const current = session.getSession();
    if (!current) {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }
    try {
      const user = await usersRepository.getUserById(current.userId);
      this.setData({ user, loading: false });
    } catch (error) {
      this.setData({ loading: false });
      wx.showToast({ title: "账号信息加载失败", icon: "none" });
    }
  },

  bindWechat() {
    if (this.data.binding || (this.data.user && this.data.user.isWechatBound)) return;
    wx.showModal({
      title: "绑定当前微信",
      content: "为确认账号归属，需要重新输入一次账号和密码。验证成功后将自动绑定当前微信。",
      confirmText: "去验证",
      success: ({ confirm }) => {
        if (!confirm) return;
        session.clearSession();
        wx.reLaunch({ url: "/auth/pages/login/login?source=bindWechat" });
      }
    });
  },

  goPassword() {
    wx.navigateTo({ url: "/user/pages/me/password/password" });
  }
});
