const session = require("../../../../utils/session");
const usersRepository = require("../../../../utils/usersRepository");
const { debounce } = require("../../../../utils/debounce");

Page({
  data: {
    user: null,
    avatarText: "柚",
    avatarImageError: false,
    consignmentDesc: "查看寄售说明与开通方式",
    isGuest: false
  },

  onLoad() {
    this.goLogin = debounce(this.goLogin.bind(this), 800);
    this.goSecurity = debounce(this.goSecurity.bind(this), 800);
    this.goPassword = debounce(this.goPassword.bind(this), 800);
    this.goConsignment = debounce(this.goConsignment.bind(this), 800);
    this.logout = debounce(this.logout.bind(this), 800);
  },

  async onShow() {
    const tabBar = typeof this.getTabBar === "function" ? this.getTabBar() : null;
    if (tabBar) tabBar.setData({ selected: 1 });
    const current = session.getSession();
    if (!current) {
      this.setData({
        user: null,
        avatarText: "",
        avatarImageError: false,
        consignmentDesc: "了解寄售流程与规则",
        isGuest: true
      });
      return;
    }

    try {
      const user = await usersRepository.getUserById(current.userId);
      const nickname = String((user && user.nickname) || current.account || "柚子糖不甜");
      const enabled = !!(user && user.isAgentEnabled);
      this.setData({
        user: { ...user, account: current.account, nickname },
        avatarText: nickname.slice(0, 1),
        avatarImageError: false,
        consignmentDesc: enabled ? "寄售商品 · 出售 · 结算" : "查看寄售说明与开通方式",
        isGuest: false
      });
    } catch (error) {
      wx.showToast({ title: "用户信息加载失败", icon: "none" });
    }
  },

  onAvatarError() {
    this.setData({ avatarImageError: true });
  },

  goLogin() {
    wx.navigateTo({ url: "/auth/pages/entry/entry" });
  },

  copyUserId() {
    const publicId = String((this.data.user && this.data.user.publicId) || "").trim();
    if (!publicId) return;
    wx.setClipboardData({
      data: publicId,
      success: () => wx.showToast({ title: "ID已复制", icon: "success" }),
      fail: () => wx.showToast({ title: "复制失败，请稍后重试", icon: "none" })
    });
  },

  goSecurity() {
    if (!session.getSession()) {
      this.goLogin();
      return;
    }
    wx.navigateTo({ url: "/user/pages/me/security/security" });
  },

  goPassword() {
    wx.navigateTo({ url: "/user/pages/me/password/password" });
  },

  async goConsignment() {
    const current = session.getSession();
    if (!current) {
      wx.navigateTo({ url: "/user/pages/consignment/intro/intro" });
      return;
    }

    try {
      const user = await usersRepository.getUserById(current.userId);
      const url = user && user.isAgentEnabled
        ? "/user/pages/consignment/home/home"
        : "/user/pages/consignment/intro/intro";
      wx.navigateTo({ url });
    } catch (error) {
      wx.showToast({ title: "寄售信息加载失败", icon: "none" });
    }
  },

  logout() {
    wx.showModal({
      title: "退出登录",
      content: "确认退出当前账号吗？",
      success: ({ confirm }) => {
        if (!confirm) {
          return;
        }

        session.clearSession();
        wx.reLaunch({
          url: "/auth/pages/entry/entry"
        });
      }
    });
  }
});
