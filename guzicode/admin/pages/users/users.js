const PRODUCTS_COLLECTION = "products";
const SETTLEMENT_RECORDS_COLLECTION = "settlement_records";
const { addOperationLog, formatFailureContext } = require("../../../utils/adminSettings");
const { navigateAdminRoot } = require("../../../utils/adminNavigation");
const { debounce } = require("../../../utils/debounce");
const { getUserRateFraction, normalizeRateFraction } = require("../../../utils/consignmentRate");
const { buildDatabasePendingSettlementItems, reconcileDatabaseInventory } = require("../../../utils/settlementPresentation");
const { getInventoryCounts } = require("../../../utils/productPresentation");
const { ensureCloudImages } = require("../../../utils/cloudFile");
const dataAccessService = require("../../../utils/dataAccessService");
const productsRepository = require("../../../utils/productsRepository");
const usersRepository = require("../../../utils/usersRepository");
const authService = require("../../../utils/authService");
const session = require("../../../utils/session");

const POSTER_CANVAS_WIDTH = 620;
const POSTER_CARD_WIDTH = 510;
const POSTER_PADDING = 38;
const POSTER_FIRST_PAGE_LIMIT = 4;
const POSTER_NEXT_PAGE_LIMIT = 6;
let productOwnerLinksMigrationPromise = null;

function fmt2(value) {
  return Number(value || 0).toFixed(2);
}

function calcPayableAmount(price, quantity, rateFraction) {
  const grossAmount = Number(price || 0) * Number(quantity || 0);
  const commissionAmount = grossAmount * normalizeRateFraction(rateFraction);
  return grossAmount - commissionAmount;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatDateTimeLabel(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatCompactDate(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

function formatDateInput(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatMonthLabel(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})$/);
  return match ? `${match[1]}年${Number(match[2])}月` : "选择月份";
}

function startOfDay(value) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

function buildDraftSettlementNo(user, now = Date.now()) {
  const date = new Date(now);
  const datePart = formatCompactDate(date);
  const timePart = `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  const randomPart = Math.random().toString(36).slice(2, 4).toUpperCase().padEnd(2, "0");
  return `JS${datePart}${timePart}${randomPart}`;
}

function formatDateLabel(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function diffDaysFromNow(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const now = Date.now();
  const diff = now - date.getTime();
  return diff >= 0 ? Math.floor(diff / (24 * 60 * 60 * 1000)) : 0;
}

function formatRegisteredDuration(value) {
  const start = new Date(value || 0);
  if (Number.isNaN(start.getTime())) return "-";
  const days = Math.max(0, Math.floor((Date.now() - start.getTime()) / 86400000));
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  const remainDays = (days % 365) % 30;
  return `${years} 年 ${months} 个月 ${remainDays} 天`;
}

function pickLastActiveAt(user) {
  return (
    user.lastLoginAt ||
    user.lastLoginTime ||
    user.lastLoginDate ||
    user.lastSignInAt ||
    user.loginAt ||
    null
  );
}

function roleTypeFromUser(user) {
  if (user.role === "consignment_user" || user.isAgentEnabled) return "consignment";
  return "normal";
}

function normalizeText(value) {
  return String(value || "").trim();
}

function maskContact(value) {
  const text = normalizeText(value);
  if (!text) return "-";
  if (/^1\d{10}$/.test(text)) return `${text.slice(0, 3)}****${text.slice(-4)}`;
  if (text.length <= 4) return text;
  return `${text.slice(0, 2)}***${text.slice(-2)}`;
}

function productBelongsToUser(product, user) {
  if (!product || !user) {
    return false;
  }

  const productOwnerUserId = normalizeText(product.ownerUserId);
  const userId = normalizeText(user.id || user._id);
  if (productOwnerUserId) {
    return Boolean(userId && productOwnerUserId === userId);
  }

  const productOwner = normalizeText(product.owner);
  if (!productOwner) {
    return false;
  }

  const userNickname = normalizeText(user.nickname || user.name);
  const userAccount = normalizeText(user.account);
  const userIdText = normalizeText(user.id || user._id);
  
  // 额外匹配：商品 owner 匹配用户的 id 字段
  if (userIdText && productOwner === userIdText) {
    return true;
  }

  return Boolean(
    (userNickname && productOwner === userNickname)
    || (userAccount && productOwner === userAccount)
  );
}

function canDeleteUser(user) {
  return !!(user && user.id);
}

function normalizeMoneyValue(value) {
  return Number(value || 0).toFixed(2);
}

function buildSettlementItemFingerprint(item) {
  return JSON.stringify({
    productId: String((item && (item.productId || item.id)) || "").trim(),
    batchIndex: Number(item && item.batchIndex),
    soldQty: Number(item && item.soldQty || 0),
    price: normalizeMoneyValue(item && item.price),
    saleAmount: normalizeMoneyValue(item && item.saleAmount),
    payableAmount: normalizeMoneyValue(item && item.payableAmount),
    rateFraction: normalizeMoneyValue(normalizeRateFraction(item && item.rateFraction))
  });
}

function buildSettlementRecordFingerprint(record) {
  const items = Array.isArray(record && record.settlementItems) ? record.settlementItems : [];
  const sortedItems = items
    .map((item) => buildSettlementItemFingerprint(item))
    .sort();

  return JSON.stringify({
    userId: String(record && record.userId || "").trim(),
    date: String(record && record.date || "").trim(),
    month: String(record && record.month || "").trim(),
    items: Number(record && record.items || 0),
    gross: normalizeMoneyValue(record && record.gross),
    commission: normalizeMoneyValue(record && record.commission),
    payable: normalizeMoneyValue(record && record.payable),
    actualIncome: normalizeMoneyValue(record && record.actualIncome),
    settlementItems: sortedItems
  });
}

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    contentPaddingTop: 64,
    submitting: false,
    viewTabs: [
      { id: "userList", label: "用户列表" },
      { id: "userDetail", label: "用户详情" },
      { id: "userDetailSaved", label: "详情已保存" },
      { id: "userGoods", label: "用户商品" },
      { id: "userGoodsFilters", label: "筛选下拉" },
      { id: "salesAnalysis", label: "销售数据分析" },
      { id: "pendingAnalysis", label: "待结算详情" },
      { id: "pendingItemDetail", label: "明细详情" },
      { id: "settlementDates", label: "选择结算日期" },
      { id: "soldGoods", label: "待结算" },
      { id: "settlementUsers", label: "待结算用户" },
      { id: "settlement", label: "结算" },
      { id: "settledList", label: "已结算" },
      { id: "settledDetail", label: "结算详情" },
      { id: "confirmDialog", label: "确认弹窗" },
      { id: "emptyUser", label: "空态" }
    ],
    currentView: "userList",
    analysisRange: "30",
    analysisCustomStart: "",
    analysisCustomEnd: "",
    selectedSettlementMonth: formatDateInput(new Date()).slice(0, 7),
    selectedSettlementMonthText: formatMonthLabel(formatDateInput(new Date()).slice(0, 7)),
    salesMetrics: { pendingPayable: "0.00", settledGross: "0.00", settledPayable: "0.00", actualSales: "0.00", platformIncome: "0.00", pendingPlatform: "0.00", settledCommission: "0.00", pendingCommission: "0.00", pendingItems: 0, settledItems: 0 },
    analysisPendingItems: [],
    analysisSettledRecords: [],
    pendingItemDetail: null,
    settlementDateGroups: [],
    // 用户商品筛选
    userGoodsStatusOptions: ["全部状态", "已上架", "已下架", "已售出", "已结算"],
    userGoodsStatusIndex: 0,
    userGoodsRoleOptions: ["角色"],
    userGoodsRoleIndex: 0,
    userGoodsTypeOptions: ["类型"],
    userGoodsTypeIndex: 0,
    userGoodsIpOptions: ["全部 IP"],
    userGoodsIpIndex: 0,
    userGoodsTab: "all",
    userGoodsCounts: { all: 0, up: 0, sold: 0, settled: 0, down: 0 },
    userGoodsBatchMode: false,
    selectedGoodsIds: [],
    activeDropdown: null,
    filteredUserGoodsItems: [],
    loadingUsers: true,
    usersLoaded: false,
    viewTitle: "用户管理",
    viewSubtitle: "",
    roleOptions: ["全部用户", "寄售用户", "普通用户"],
    inactiveOptions: ["未登录时长", "30天", "60天", "90天", "120天", "365天"],
    selectedRoleIndex: 0,
    selectedInactiveIndex: 0,
    showRoleDropdown: false,
    showInactiveDropdown: false,
    multiSelect: false,
    selectedUserIds: [],
    allSelectableChecked: false,
    userListKeyword: "",
    userGoodsKeyword: "",
    users: [],
    filteredUsers: [],
    userSummary: { total: 0, consigning: 0, disabled: 0, todayAdded: 0 },
    currentUser: null,
    userGoodsItems: [],
    networkOnline: true,
    pageError: "",
    soldItems: [],
    soldGoodsExpanded: false,
    soldSummaryExpanded: true,
    settlementEntryFromStats: false,
    pendingUserKeyword: "",
    pendingUsers: [],
    filteredPendingUsers: [],
    pendingTotalAmount: "0.00",
    pendingTotalUsers: 0,
    pendingTotalGoods: 0,
    pendingTotalOrders: 0,
    selectedSoldCount: 0,
    soldTotalPayable: "0.00",
    soldTotalGross: "0.00",
    soldTotalActualIncome: "0.00",
    soldTotalSpreadText: "+ ¥0.00",
    soldTotalSpreadClass: "money-text-positive",
    soldTotalCommission: "0.00",
    settlementItems: [],
      settlementDraftNo: "",
      settlementDraftCreatedAt: "",
      settlementGross: "0.00",
      settlementCommission: "0.00",
      settlementPayable: "0.00",
      settlementActualIncome: "",
      settlementSpreadText: "+ ¥0.00",
      settlementSpreadClass: "money-text-positive",
      settlementVouchers: [],
    settledRecords: [],
    settledListReturnView: "",
    settledDetail: null,
    settledDetailPayable: "0.00",
    settledDetailGross: "0.00",
    settledDetailCommission: "0.00",
    settledDetailActualIncome: "0.00",
    settledTotalPayable: "0.00",
    settledTotalItems: 0,
    settledTotalTimes: 0,
    generatingSettlementPoster: false,
    showSettlementPosterPreview: false,
    settlementPosterImages: [],
    settlementPosterCurrent: 0,
    settlementPosterOrderNo: "",
    settlementPosterDateText: "",
    posterCanvasWidth: POSTER_CANVAS_WIDTH,
    posterCanvasHeight: 1200,
    isEditing: false,
    editingField: null,
    tempData: { nickname: "", contact: "", rate: "" },
    errors: { nickname: "", contact: "", rate: "" },
    showConfirmDialog: false,
    dialogType: "",
    dialogTitle: "",
    dialogContent: "",
    dialogConfirmText: "",
    dialogCancelText: "取消",
    unbindReason: "",
    unbindReasonError: "",
    unbindSubmitting: false,
    _pageAlive: true,
    _onLoadCompleted: false
  },

  async onLoad(options = {}) {
    this.handleBack = debounce(this.handleBack.bind(this), 500);
    this.switchView = debounce(this.switchView.bind(this), 500);
    this.saveEdit = debounce(this.saveEdit.bind(this), 800);
    this.submitSettlement = debounce(this.submitSettlement.bind(this), 800);
    this.handleBatchDeleteUsers = debounce(this.handleBatchDeleteUsers.bind(this), 800);
    
    const currentSession = session.getSession();
    if (!currentSession || currentSession.role !== "admin") {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }
    const sysInfo = wx.getSystemInfoSync();
    const menuBtn = wx.getMenuButtonBoundingClientRect();
    const statusBarHeight = sysInfo.statusBarHeight || 20;
    const capGap = menuBtn ? (menuBtn.top - statusBarHeight) * 2 : 8;
    const navBarHeight = menuBtn ? menuBtn.height + capGap : 44;
    const contentPaddingTop = statusBarHeight + navBarHeight;
    this._skipNextOnShowRefresh = true;
    const initialView = String(options.view || "").trim() === "settlementUsers"
      ? "settlementUsers"
      : "userList";
    this.setData({
      statusBarHeight,
      navBarHeight,
      contentPaddingTop,
      _pageAlive: true,
      currentView: initialView,
      settlementEntryFromStats: initialView === "settlementUsers",
      ...this.getViewCopy(initialView)
    });
    this.bindNetworkStatus();
    await this.loadUsersFromDb();
    const keyword = String(options.keyword || "").trim();
    if (keyword) {
      this.setData({ userListKeyword: keyword });
      this.applyRoleFilter();
    }
    await this.restoreViewFromOptions(options);
    this.setData({ _onLoadCompleted: true });
    if (this.data.currentView === "userList" && !wx.getStorageSync("adminProductOwnerLinksMigrationDone")) {
      setTimeout(() => {
        if (!this.data._pageAlive || this.data.currentView !== "userList" || productOwnerLinksMigrationPromise) return;
        productOwnerLinksMigrationPromise = this.migrateProductOwnerLinks(this.data.users)
          .catch((e) => { console.warn("migrateProductOwnerLinks skipped:", e && e.message); })
          .finally(() => { productOwnerLinksMigrationPromise = null; });
      }, 1200);
    }
  },

  onUnload() {
    this.setData({ _pageAlive: false });
    if (this._networkStatusHandler && wx.offNetworkStatusChange) {
      wx.offNetworkStatusChange(this._networkStatusHandler);
    }
    this._networkStatusHandler = null;
    this._networkStatusBound = false;
  },

  onHide() {
    this.setData({ _pageAlive: false });
  },

  onShow() {
    const currentSession = session.getSession();
    if (!currentSession || currentSession.role !== "admin") {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }
    const sysInfo = wx.getSystemInfoSync();
    const menuBtn = wx.getMenuButtonBoundingClientRect();
    const statusBarHeight = sysInfo.statusBarHeight || 20;
    const capGap = menuBtn ? (menuBtn.top - statusBarHeight) * 2 : 8;
    const navBarHeight = menuBtn ? menuBtn.height + capGap : 44;
    const contentPaddingTop = statusBarHeight + navBarHeight;
    this.setData({ statusBarHeight, navBarHeight, contentPaddingTop, _pageAlive: true });
    if (this._skipNextOnShowRefresh) {
      this._skipNextOnShowRefresh = false;
      return;
    }
    // 只有在 onLoad 完成后才刷新数据，避免首次加载时重复调用
    if (this.data._onLoadCompleted) {
      this.refreshData();
    }
  },

  async refreshData() {
    // 刷新用户数据和统计
    await this.loadUsersFromDb();
    // 如果当前有选中的用户，重新加载该用户的详细数据
    if (this.data.currentView === "settlementUsers") {
      await this.loadPendingSettlementUsers();
      return;
    }
    if (this.data.currentUser && this.data.currentView !== 'userList') {
      const updatedUser = this.data.users.find((u) => u.id === this.data.currentUser.id) || null;
      if (updatedUser) {
        this.setData({ currentUser: updatedUser });
      }
      // 根据当前视图重新加载对应数据
      if (this.data.currentView === 'userGoods') {
        await this.loadUserGoodsForCurrentUser();
      } else if (this.data.currentView === 'soldGoods') {
        await this.loadSoldItemsForCurrentUser();
      } else if (this.data.currentView === 'settledList') {
        await this.loadSettledRecordsForCurrentUser();
      } else if (["salesAnalysis", "pendingAnalysis", "pendingItemDetail", "settlementDates"].includes(this.data.currentView)) {
        await this.loadSalesAnalysis();
      } else if (this.data.currentView === 'userDetail') {
        await this.refreshCurrentUserDetailStats();
      }
    }
  },

  bindNetworkStatus() {
    if (this._networkStatusHandler && wx.offNetworkStatusChange) {
      wx.offNetworkStatusChange(this._networkStatusHandler);
    }
    wx.getNetworkType({
      success: (res) => {
        const online = res.networkType && res.networkType !== "none";
        this._lastNetworkOnline = !!online;
        this._networkStatusReady = true;
        this.setData({ networkOnline: online });
      }
    });
    this._networkStatusHandler = (res) => {
      const online = !!res.isConnected;
      const prevOnline = typeof this._lastNetworkOnline === "boolean" ? this._lastNetworkOnline : null;
      this._lastNetworkOnline = online;
      this.setData({ networkOnline: online });
      if (!this._networkStatusReady) {
        this._networkStatusReady = true;
        return;
      }
      if (prevOnline === online) {
        return;
      }
      if (!online) {
        wx.showToast({ title: "网络已断开", icon: "none" });
      } else {
        wx.showToast({ title: "网络已恢复", icon: "none" });
      }
    };
    wx.onNetworkStatusChange(this._networkStatusHandler);
    this._networkStatusBound = true;
  },

  getFriendlyErrorMessage(error, fallback = "操作失败，请稍后重试") {
    const msg = String((error && (error.errMsg || error.message)) || "");
    if (!this.data.networkOnline || /network|timeout|fail/i.test(msg)) return "网络异常，请检查网络后重试";
    if (/permission|auth|denied/i.test(msg)) return "暂无操作权限，请联系管理员";
    if (/collection|not exist|db/i.test(msg)) return "数据集合未初始化，请先创建云数据库集合";
    return fallback;
  },

  handlePageError(error, fallback) {
    const message = this.getFriendlyErrorMessage(error, fallback);
    this.setData({ pageError: message });
    wx.showToast({ title: message, icon: "none" });
  },

  clearPageError() {
    if (this.data.pageError) this.setData({ pageError: "" });
  },

  async migrateProductOwnerLinks(existingUsers = []) {
    const migrationKey = "adminProductOwnerLinksMigrationDone";
    if (wx.getStorageSync(migrationKey)) return;
    try {
      const users = Array.isArray(existingUsers) ? existingUsers : [];
      const products = await dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
        fields: { _id: true, ownerUserId: true, owner: true }
      });
      const idsByAccount = {};
      const idsByNickname = {};
      users.forEach((u) => {
        const account = String(u.account || "").trim();
        const nickname = String(u.nickname || "").trim();
        if (account) idsByAccount[account] = [...(idsByAccount[account] || []), u._id];
        if (nickname) idsByNickname[nickname] = [...(idsByNickname[nickname] || []), u._id];
      });
      const targets = products.filter((p) => !p.ownerUserId && p.owner);
      if (!targets.length) {
        wx.setStorageSync(migrationKey, true);
        return;
      }
      await Promise.all(
        targets.map((p) => {
          const owner = String(p.owner || "").trim();
          const accountMatches = idsByAccount[owner] || [];
          const nicknameMatches = idsByNickname[owner] || [];
          const ownerUserId = accountMatches.length === 1
            ? accountMatches[0]
            : (nicknameMatches.length === 1 ? nicknameMatches[0] : "");
          if (!ownerUserId) return Promise.resolve();
          return dataAccessService.updateDocById(PRODUCTS_COLLECTION, p._id, {
            ownerUserId,
            updatedAt: new Date()
          });
        })
      );
      wx.setStorageSync(migrationKey, true);
    } catch (e) {
      throw e;
    }
  },

  async fetchAll(collectionName, where = null, fields = null) {
    return dataAccessService.fetchAll(collectionName, { where, fields });
  },

  async fetchSettlementRecordsForUser(user) {
    const userId = normalizeText(user && (user.id || user._id));
    const account = normalizeText(user && user.account);
    const nickname = normalizeText(user && (user.nickname || user.name));
    const queries = [];
    if (userId) queries.push(this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, { userId }));
    if (account) queries.push(this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, { userAccount: account }));
    if (nickname) queries.push(this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, { userNickname: nickname }));
    const groups = await Promise.all(queries);
    const records = new Map();
    groups.flat().forEach((record) => {
      if (!record) return;
      const recordUserId = normalizeText(record.userId);
      const recordAccount = normalizeText(record.userAccount);
      const recordNickname = normalizeText(record.userNickname);
      const matched = (userId && recordUserId === userId)
        || (account && recordAccount === account)
        || (!recordUserId && !recordAccount && nickname && recordNickname === nickname);
      if (!matched) return;
      const key = normalizeText(record._id || record.id || record.settlementNo);
      if (key) records.set(key, record);
    });
    return Array.from(records.values());
  },

  async loadUsersFromDb() {
    this.setData({ loadingUsers: true });
    try {
      this.clearPageError();
      const rawUsers = await usersRepository.listUsers();
      const users = rawUsers
        .map((u) => {
          const roleType = roleTypeFromUser(u);
          const nickname = String(u.nickname || "").trim() || String(u.account || "").trim();
          const ratePercent = Math.round(Number(u.platformRate || 0) * 100);
          const lastActiveAt = pickLastActiveAt(u);
          const lastLoginText = formatDateLabel(lastActiveAt);
          const inactiveDays = diffDaysFromNow(lastActiveAt);
          return {
            ...u,
            id: u._id,
            roleType,
            initial: nickname ? nickname.charAt(0) : "用",
            name: nickname,
            nickname,
            account: String(u.account || ""),
            publicId: String(u.publicId || ""),
            contact: String(u.contactWechat || u.contactMobile || ""),
            displayContact: maskContact(u.contactWechat || u.contactMobile),
            rate: Number.isFinite(ratePercent) ? ratePercent : 0,
            canConsign: !!u.isAgentEnabled,
            goodsCount: 0,
            soldCount: 0,
            pendingSettlementCount: 0,
            settledGoodsCount: 0,
            settledCount: 0,
            lastLoginText,
            registeredAtText: formatDateTimeLabel(u.createdAt || u.registeredAt),
            registeredDurationText: formatRegisteredDuration(u.createdAt || u.registeredAt),
            lastLoginAtText: lastActiveAt ? formatDateTimeLabel(lastActiveAt) : "暂无记录",
            lastActiveAt,
            inactiveDays,
            badge: u.isAgentEnabled ? "寄售用户" : "普通用户",
            badgeClass: u.isAgentEnabled ? "status-pill status-pill--consignment-user" : "status-pill status-pill--normal",
            cardClass: u.isAgentEnabled ? "list-card--consignment" : "list-card--normal"
          };
        });
      const selectedUserIds = this.data.selectedUserIds.filter((id) => users.some((item) => item.id === id));
      const today = formatDateLabel(Date.now());
      const userSummary = {
        total: users.length,
        consigning: users.filter((item) => item.canConsign).length,
        disabled: users.filter((item) => !item.canConsign).length,
        todayAdded: users.filter((item) => formatDateLabel(item.createdAt) === today).length
      };
      this.setData({ users, userSummary, selectedUserIds, loadingUsers: false, usersLoaded: true });
      this.applyRoleFilter();
      if (!["userList", "settlementUsers"].includes(this.data.currentView)) {
        this.refreshUserStats().catch((error) => {
          console.warn("refreshUserStats skipped:", error && error.message);
        });
      }
    } catch (e) {
      this.setData({ loadingUsers: false });
      this.handlePageError(e, "用户数据加载失败");
      console.error("loadUsersFromDb error:", e);
    }
  },

  async restoreViewFromOptions(options = {}) {
    const userId = String(options.userId || "").trim();
    const target = String(options.view || "").trim();
    if (target === "settlementUsers") {
      this.setData({
        currentView: "settlementUsers",
        settlementEntryFromStats: true,
        ...this.getViewCopy("settlementUsers")
      });
      await this.loadPendingSettlementUsers();
      return;
    }
    if (!userId) {
      return;
    }

    const user = (this.data.users || []).find((item) => item.id === userId) || null;
    if (!user) {
      return;
    }

    this.setData({
      currentUser: user
    });

    if (target === "userGoods") {
      this.setData({
        currentView: "userGoods",
        ...this.getViewCopy("userGoods")
      });
      await this.loadUserGoodsForCurrentUser();
      return;
    }

    if (target === "soldGoods") {
      this.setData({
        currentView: "soldGoods",
        ...this.getViewCopy("soldGoods")
      });
      await this.loadSoldItemsForCurrentUser();
      return;
    }

    if (target === "settledList") {
      this.setData({
        currentView: "settledList",
        ...this.getViewCopy("settledList")
      });
      await this.loadSettledRecordsForCurrentUser();
      return;
    }

    this.setData({
      currentView: "userDetail",
      ...this.getViewCopy("userDetail")
    });
  },

  async refreshUserStats() {
    const [products, settlementRecords] = await Promise.all([
      productsRepository.getProductListProducts(),
      this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, null, {
        _id: true, userId: true, userAccount: true, userNickname: true,
        items: true, actualIncome: true, gross: true, commission: true,
        payable: true, createdAt: true, date: true, settlementItems: true
      })
    ]);
    const sourceUsers = this.data.users || [];
    const productsByUser = new Map(sourceUsers.map((user) => [String(user.id || user._id || ""), []]));
    const usersByOwner = new Map();
    const usersById = new Map();
    sourceUsers.forEach((user) => {
      const userId = String(user.id || user._id || "");
      if (userId) usersById.set(userId, user);
      [user.nickname || user.name, user.account, user.id || user._id].forEach((value) => {
        const key = normalizeText(value);
        if (!key) return;
        const owners = usersByOwner.get(key) || new Map();
        owners.set(userId, user);
        usersByOwner.set(key, owners);
      });
    });
    (products || []).forEach((product) => {
      const ownerUserId = normalizeText(product.ownerUserId);
      const owner = normalizeText(product.owner);
      const matchedUsers = ownerUserId
        ? [usersById.get(ownerUserId)].filter(Boolean)
        : Array.from((usersByOwner.get(owner) || new Map()).values());
      matchedUsers.forEach((user) => {
        const id = String(user.id || user._id || "");
        const list = productsByUser.get(id);
        if (list) list.push(product);
      });
    });
    const settlementsByUser = new Map();
    (settlementRecords || []).forEach((record) => {
      const id = String(record.userId || "");
      if (!id) return;
      const list = settlementsByUser.get(id) || [];
      list.push(record);
      settlementsByUser.set(id, list);
    });

    const users = sourceUsers.map((user) => {
      const userId = String(user.id || user._id || "");
      const matched = productsByUser.get(userId) || [];
      const userSettlementRecords = settlementsByUser.get(userId) || [];
      const goodsCount = matched.reduce((s, p) => s + Number(p.totalQuantity || 0), 0);
      // 与统计页和待结算明细共用同一回算逻辑。不能直接读取 soldCount：
      // 历史结算记录可能已提交但商品库存字段尚未同步，直接读取会把已结算商品再次算作待结算。
      const pendingItems = matched.flatMap((product) => buildDatabasePendingSettlementItems(
        product,
        settlementRecords,
        getUserRateFraction(user)
      ));
      const pendingSettlementCount = pendingItems.reduce((sum, item) => sum + Number(item.soldQty || 0), 0);
      const settledGoodsCount = userSettlementRecords.reduce((sum, record) => sum + Number(record.items || 0), 0);
      const soldCount = pendingSettlementCount + settledGoodsCount;
      const settledCount = userSettlementRecords.length;
      const onSaleCount = matched.reduce((sum, product) => {
        if (product.status !== "up") return sum;
        return sum + getInventoryCounts(product).remainingCount;
      }, 0);
      const cumulativeSales = userSettlementRecords.reduce((sum, record) => sum + Number(record.actualIncome || 0), 0);
      const settledGross = userSettlementRecords.reduce((sum, record) => sum + Number(record.gross || 0), 0);
      const settledCommission = userSettlementRecords.reduce((sum, record) => sum + Number(record.commission || 0), 0);
      const settledPayable = userSettlementRecords.reduce((sum, record) => sum + Number(record.payable || 0), 0);
      const pendingAmount = pendingItems.reduce((sum, item) => sum + Number(item.payableAmount || 0), 0);
      const now = new Date();
      const currentMonthSales = userSettlementRecords.reduce((sum, record) => {
        const date = new Date(record.createdAt || record.date || 0);
        if (Number.isNaN(date.getTime()) || date.getFullYear() !== now.getFullYear() || date.getMonth() !== now.getMonth()) return sum;
        return sum + Number(record.actualIncome || 0);
      }, 0);
      return {
        ...user,
        goodsCount,
        onSaleCount,
        soldCount,
        pendingSettlementCount,
        settledGoodsCount,
        settledCount,
        cumulativeSalesText: fmt2(cumulativeSales),
        settledGrossText: fmt2(settledGross),
        settledCommissionText: fmt2(settledCommission),
        settledPayableText: fmt2(settledPayable),
        pendingAmountText: fmt2(pendingAmount),
        currentMonthSalesText: fmt2(currentMonthSales)
      };
    });
    this.setData({ users }, () => this.applyRoleFilter());
    if (this.data.currentUser) {
      const currentUser = users.find((u) => u.id === this.data.currentUser.id) || null;
      this.setData({ currentUser });
    }
  },

  async loadPendingSettlementUsers() {
    try {
      this.clearPageError();
      const [products, settlementRecords] = await Promise.all([
        productsRepository.getAllProducts(),
        this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, null, { _id: true, settlementItems: true })
      ]);
      const users = this.data.users || [];
      const usersById = new Map();
      const usersByOwner = new Map();
      users.forEach((user) => {
        const userId = normalizeText(user.id || user._id);
        const nickname = normalizeText(user.nickname || user.name);
        const account = normalizeText(user.account);
        if (userId) usersById.set(userId, user);
        if (nickname) usersByOwner.set(nickname, user);
        if (account) usersByOwner.set(account, user);
      });

      const pendingGroups = new Map();
      (products || []).forEach((product) => {
        if (!Array.isArray(product && product.soldBatches) || !product.soldBatches.length) return;
        const ownerUserId = normalizeText(product.ownerUserId);
        const owner = normalizeText(product.owner);
        const matchedUser = ownerUserId
          ? (usersById.get(ownerUserId) || null)
          : (usersByOwner.get(owner) || null);
        const groupKey = normalizeText(matchedUser && (matchedUser.id || matchedUser._id))
          || ownerUserId
          || (owner ? `legacy:${owner}` : `product:${product._id || product.id}`);
        const user = matchedUser || {
          id: ownerUserId || groupKey,
          _id: ownerUserId || "",
          nickname: owner || "未关联用户",
          name: owner || "未关联用户",
          account: "",
          initial: (owner || "未").slice(0, 1),
          rate: 0,
          platformRate: 0
        };
        const items = buildDatabasePendingSettlementItems(product, settlementRecords, getUserRateFraction(user));
        if (!items.length) return;
        const current = pendingGroups.get(groupKey) || { user, items: [] };
        current.items.push(...items);
        pendingGroups.set(groupKey, current);
      });

      const pendingUsers = Array.from(pendingGroups.values()).map(({ user, items }) => {
        const goodsCount = items.reduce((sum, item) => sum + Number(item.soldQty || 0), 0);
        const orderKeys = new Set(items.map((item) => String(item.orderId || `${item.id || item.productId}-${item.batchIndex}`)));
        const payable = items.reduce((sum, item) => sum + Number(item.payableAmount || 0), 0);
        return {
          ...user,
          pendingItems: items,
          pendingGoodsCount: goodsCount,
          pendingOrderCount: orderKeys.size,
          pendingPayable: payable,
          pendingPayableText: fmt2(payable),
          avatarUrl: user.avatarUrl || user.avatar || ""
        };
      }).sort((left, right) => right.pendingPayable - left.pendingPayable || String(left.nickname || "").localeCompare(String(right.nickname || "")));
      this.setData({
        pendingUsers,
        pendingTotalAmount: fmt2(pendingUsers.reduce((sum, user) => sum + user.pendingPayable, 0)),
        pendingTotalUsers: pendingUsers.length,
        pendingTotalGoods: pendingUsers.reduce((sum, user) => sum + user.pendingGoodsCount, 0),
        pendingTotalOrders: pendingUsers.reduce((sum, user) => sum + user.pendingOrderCount, 0)
      });
      this.applyPendingUserFilter();
    } catch (error) {
      this.handlePageError(error, "待结算用户加载失败");
      this.setData({ pendingUsers: [], filteredPendingUsers: [] });
    }
  },

  applyPendingUserFilter() {
    const keyword = normalizeText(this.data.pendingUserKeyword).toLowerCase();
    const filteredPendingUsers = (this.data.pendingUsers || []).filter((user) => {
      if (!keyword) return true;
      return String(user.nickname || user.name || user.account || "").toLowerCase().includes(keyword);
    });
    this.setData({ filteredPendingUsers });
  },

  onPendingUserKeywordInput(event) {
    this.setData({ pendingUserKeyword: event.detail.value || "" }, () => this.applyPendingUserFilter());
  },

  async openPendingUserDetail(event) {
    const userId = String(event.currentTarget.dataset.userId || "");
    const user = (this.data.pendingUsers || []).find((item) => String(item.id) === userId)
      || (this.data.users || []).find((item) => String(item.id) === userId);
    if (!user) {
      wx.showToast({ title: "用户信息已更新", icon: "none" });
      await this.loadPendingSettlementUsers();
      return;
    }
    this.setData({ currentUser: user, currentView: "soldGoods", ...this.getViewCopy("soldGoods") });
    await this.loadSoldItemsForCurrentUser();
  },

  async refreshCurrentUserDetailStats(options = {}) {
    const forceUserDetail = !!(options && options.forceUserDetail);
    const currentUser = this.data.currentUser;
    if (!currentUser || !currentUser.id) {
      return;
    }

    await this.loadUsersFromDb();
    const latestUser = (this.data.users || []).find((item) => item.id === currentUser.id) || null;
    if (!latestUser) {
      return;
    }

    const settledRecords = await this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, { userId: currentUser.id }, {
      _id: true, items: true
    });
    const settledGoodsCount = settledRecords.reduce((sum, item) => sum + Number(item.items || 0), 0);
    const mergedUser = {
      ...latestUser,
      settledGoodsCount,
      soldCount: Number(latestUser.pendingSettlementCount || 0) + settledGoodsCount,
      settledCount: settledRecords.length
    };
    const users = (this.data.users || []).map((item) => (
      item.id === mergedUser.id ? mergedUser : item
    ));

    this.setData({
      users,
      currentUser: mergedUser,
      ...(forceUserDetail ? {
        currentView: "userDetail",
        ...this.getViewCopy("userDetail")
      } : {})
    });
  },

  async switchView(event) {
    const target = event.currentTarget.dataset.target;
    const userId = event.currentTarget.dataset.userId;
    if (userId) {
      const user = this.data.users.find((u) => u.id === userId) || null;
      this.setData({ currentUser: user });
    }
    const nextData = {
      currentView: target,
      showRoleDropdown: false,
      showInactiveDropdown: false,
      isEditing: false,
      editingField: null,
      ...this.getViewCopy(target)
    };
    if (target === "userGoods" && this.data.currentView !== "userGoods" && this.data.currentView !== "userGoodsFilters") {
      nextData.userGoodsKeyword = "";
    }
    if (target === "settlementDates") {
      const month = this.data.selectedSettlementMonth || formatDateInput(new Date()).slice(0, 7);
      const [year, monthNumber] = month.split("-").map(Number);
      nextData.analysisRange = "custom";
      nextData.analysisCustomStart = `${month}-01`;
      nextData.analysisCustomEnd = formatDateInput(new Date(year, monthNumber, 0));
    }
    this.setData(nextData);

    if (target === "userGoods") await this.loadUserGoodsForCurrentUser();
    if (["salesAnalysis", "pendingAnalysis", "settlementDates"].includes(target)) await this.loadSalesAnalysis();
    if (target === "soldGoods") await this.loadSoldItemsForCurrentUser();
    if (target === "settledList") await this.loadSettledRecordsForCurrentUser();
  },

  getAnalysisRangeBounds() {
    const end = startOfDay(this.data.analysisRange === "custom" && this.data.analysisCustomEnd ? this.data.analysisCustomEnd : new Date());
    end.setHours(23, 59, 59, 999);
    let start;
    if (this.data.analysisRange === "custom") {
      start = startOfDay(this.data.analysisCustomStart || end);
    } else {
      const days = Math.max(1, Number(this.data.analysisRange || 30));
      start = startOfDay(end);
      start.setDate(start.getDate() - days + 1);
    }
    return { start, end };
  },

  isInAnalysisRange(value) {
    const date = new Date(value || 0);
    if (Number.isNaN(date.getTime())) return false;
    const { start, end } = this.getAnalysisRangeBounds();
    return date >= start && date <= end;
  },

  async switchAnalysisRange(event) {
    const range = String(event.currentTarget.dataset.range || "30");
    const next = { analysisRange: range };
    if (range === "custom" && (!this.data.analysisCustomStart || !this.data.analysisCustomEnd)) {
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - 29);
      next.analysisCustomStart = formatDateInput(start);
      next.analysisCustomEnd = formatDateInput(end);
    }
    this.setData(next);
    await this.loadSalesAnalysis();
  },

  async onAnalysisDateChange(event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    const next = { [field]: event.detail.value, analysisRange: "custom" };
    const startValue = field === "analysisCustomStart" ? event.detail.value : this.data.analysisCustomStart;
    const endValue = field === "analysisCustomEnd" ? event.detail.value : this.data.analysisCustomEnd;
    if (startValue && endValue && new Date(startValue) > new Date(endValue)) {
      wx.showToast({ title: "开始日期不能晚于结束日期", icon: "none" });
      return;
    }
    this.setData(next);
    await this.loadSalesAnalysis();
  },

  async onSettlementMonthChange(event) {
    const month = event.detail.value;
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    const [year, monthNumber] = month.split("-").map(Number);
    const start = `${month}-01`;
    const end = formatDateInput(new Date(year, monthNumber, 0));
    this.setData({ selectedSettlementMonth: month, selectedSettlementMonthText: formatMonthLabel(month), analysisRange: "custom", analysisCustomStart: start, analysisCustomEnd: end });
    await this.loadSalesAnalysis();
  },

  async loadSalesAnalysis() {
    const user = this.data.currentUser;
    if (!user) return;
    try {
      const [products, settledRecords] = await Promise.all([
        productsRepository.getAllProducts(),
        this.fetchSettlementRecordsForUser(user)
      ]);
      const pendingItems = products
        .filter((product) => productBelongsToUser(product, user) && Array.isArray(product.soldBatches) && product.soldBatches.length > 0)
        .flatMap((product) => buildDatabasePendingSettlementItems(product, settledRecords, getUserRateFraction(user)))
        .filter((item) => this.isInAnalysisRange(item.soldTimeText))
        .map((item, index) => {
          const saleAmount = Number(item.saleAmount != null ? item.saleAmount : item.totalPrice || 0);
          const commission = Number(item.totalPrice || 0) * normalizeRateFraction(item.rateFraction);
          const payable = Number(item.payableAmount || 0);
          return {
            ...item,
            orderNo: `DD${formatCompactDate(item.soldTimeText)}${String(index + 1).padStart(3, "0")}`,
            commissionText: fmt2(commission),
            estimatedPlatformText: fmt2(Math.max(0, saleAmount - payable)),
            saleAmountText: fmt2(saleAmount)
          };
        });
      const filteredSettled = (settledRecords || []).filter((record) => this.isInAnalysisRange(record.createdAt || record.date));
      const pendingPayable = pendingItems.reduce((sum, item) => sum + Number(item.payableAmount || 0), 0);
      const pendingCommission = pendingItems.reduce((sum, item) => sum + Number(item.totalPrice || 0) * normalizeRateFraction(item.rateFraction), 0);
      const settledGross = filteredSettled.reduce((sum, item) => sum + Number(item.gross || 0), 0);
      const settledCommission = filteredSettled.reduce((sum, item) => sum + Number(item.commission || 0), 0);
      const settledPayable = filteredSettled.reduce((sum, item) => sum + Number(item.payable || 0), 0);
      const settledActual = filteredSettled.reduce((sum, item) => sum + Number(item.actualIncome || 0), 0);
      const pendingPlatform = pendingItems.reduce((sum, item) => sum + Math.max(0, Number(item.saleAmount || 0) - Number(item.payableAmount || 0)), 0);
      const platformIncome = filteredSettled.reduce((sum, item) => sum + Math.max(0, Number(item.actualIncome || 0) - Number(item.payable || 0)), 0);
      const settlementDateMap = new Map();
      filteredSettled.forEach((record) => {
        const date = String(record.date || formatDateInput(record.createdAt));
        const current = settlementDateMap.get(date) || { date, amount: 0, items: 0, records: [] };
        current.amount += Number(record.payable || 0);
        current.items += Number(record.items || 0);
        current.records.push(record);
        settlementDateMap.set(date, current);
      });
      const weekdayLabels = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const settlementDateGroups = Array.from(settlementDateMap.values()).sort((a, b) => new Date(b.date) - new Date(a.date)).map((item) => ({
        ...item,
        expanded: false,
        recordCount: item.records.length,
        records: item.records.map((record, index) => ({
          ...record,
          displayRecordId: record._id || record.id,
          displaySequence: index + 1,
          displayGross: fmt2(record.gross),
          displayPayable: fmt2(record.payable)
        })),
        weekday: weekdayLabels[new Date(item.date).getDay()] || "",
        amountText: fmt2(item.amount)
      }));
      this.setData({
        analysisPendingItems: pendingItems,
        analysisSettledRecords: filteredSettled,
        settlementDateGroups,
        salesMetrics: {
          pendingPayable: fmt2(pendingPayable),
          settledGross: fmt2(settledGross),
          settledPayable: fmt2(settledPayable),
          actualSales: fmt2(settledActual),
          platformIncome: fmt2(platformIncome),
          pendingPlatform: fmt2(pendingPlatform),
          settledCommission: fmt2(settledCommission),
          pendingCommission: fmt2(pendingCommission),
          pendingItems: pendingItems.reduce((sum, item) => sum + Number(item.soldQty || 0), 0),
          settledItems: filteredSettled.reduce((sum, item) => sum + Number(item.items || 0), 0)
        }
      });
    } catch (error) {
      this.handlePageError(error, "销售数据加载失败");
    }
  },

  openPendingItemDetail(event) {
    const rowKey = event.currentTarget.dataset.id;
    const item = (this.data.analysisPendingItems || []).find((entry) => entry.rowKey === rowKey) || null;
    if (!item) return;
    this.setData({ pendingItemDetail: item, currentView: "pendingItemDetail", ...this.getViewCopy("pendingItemDetail") });
  },

  openPendingAnalysisPage() {
    const user = this.data.currentUser;
    if (!user || !user.id) return;
    wx.navigateTo({ url: `/admin/pages/users/pending-analysis/pending-analysis?userId=${encodeURIComponent(user.id)}` });
  },

  generateSettlementFromAnalysis() {
    const items = (this.data.analysisPendingItems || []).map((item) => ({ ...item, selected: true }));
    if (!items.length) return wx.showToast({ title: "当前日期范围暂无待结算商品", icon: "none" });
    this.setData({ soldItems: items, currentView: "soldGoods", ...this.getViewCopy("soldGoods") });
    this.recalcSoldSummary();
  },

  openSettlementDate(event) {
    const date = event.currentTarget.dataset.date;
    const group = (this.data.settlementDateGroups || []).find((item) => item.date === date);
    if (!group || !group.records.length) return;
    this.setData({
      settledRecords: group.records,
      settledListReturnView: "settlementDates",
      settledDetailReturnView: "settledList",
      currentView: "settledList",
      ...this.getViewCopy("settledList")
    });
    this.recalcSettledSummary();
  },

  toggleSettlementDateRecords(event) {
    const date = event.currentTarget.dataset.date;
    if (!date) return;
    const settlementDateGroups = (this.data.settlementDateGroups || []).map((group) => (
      group.date === date ? { ...group, expanded: !group.expanded } : group
    ));
    this.setData({ settlementDateGroups });
  },

  openSettlementRecordFromDate(event) {
    const date = event.currentTarget.dataset.date;
    const recordId = event.currentTarget.dataset.id;
    const group = (this.data.settlementDateGroups || []).find((item) => item.date === date);
    if (!group || !group.records.length || !recordId) return;
    this.setData({
      settledRecords: group.records,
      settledDetailReturnView: "settlementDates"
    });
    this.openSettledDetail({ currentTarget: { dataset: { id: recordId } } });
  },

  onSettledDetailDateChange(event) {
    const date = event.detail.value;
    const source = this.data.analysisSettledRecords && this.data.analysisSettledRecords.length ? this.data.analysisSettledRecords : (this.data.settledRecords || []);
    const record = source.find((item) => String(item.date || formatDateInput(item.createdAt)) === date);
    if (!record) {
      wx.showToast({ title: "该日期暂无结算记录", icon: "none" });
      return;
    }
    this.openSettledDetail({ currentTarget: { dataset: { id: record._id || record.id } } });
  },

  openUserDetailById(userId) {
    const user = this.data.users.find((u) => u.id === userId) || null;
    this.setData({
      currentUser: user,
      currentView: "userDetail",
      showRoleDropdown: false,
      showInactiveDropdown: false,
      isEditing: false,
      editingField: null,
      ...this.getViewCopy("userDetail")
    });
    this.refreshCurrentUserDetailStats();
  },

  handleUserCardTap(event) {
    const userId = event.currentTarget.dataset.userId;
    if (!userId) return;
    if (this.data.multiSelect) {
      this.toggleUserSelectionById(userId);
      return;
    }
    this.openUserDetailById(userId);
  },

  getGoodsStatusMeta(product, inventory = getInventoryCounts(product)) {
    const { totalQuantity: total, soldCount: sold, settledCount: settled, remainingCount: remaining } = inventory;
    // 此标签是待结算商品入口。部分售出时仍可能有可售库存，但不能因此从“已售出”中漏掉。
    if (sold > 0) return { key: "sold", label: "已售出", className: "goods-status-pill--sold" };
    if (remaining <= 0 && total > 0 && settled > 0) {
      return { key: "settled", label: "已结算", className: "goods-status-pill--settled" };
    }
    if (product.status === "up" || product.status === "down") {
      return product.status === "up"
        ? { key: "up", label: "已上架", className: "goods-status-pill--up" }
        : { key: "down", label: "已下架", className: "goods-status-pill--down" };
    }
    return { key: "up", label: "已上架", className: "goods-status-pill--up" };
  },

  async loadUserGoodsForCurrentUser() {
    const user = this.data.currentUser;
    if (!user) return;
    const [allProducts, settlementRecords] = await Promise.all([
      productsRepository.getAllProducts(),
      this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, null, { _id: true, settlementItems: true })
    ]);
    const products = allProducts.filter((p) => productBelongsToUser(p, user));
    // 按 _id 去重，避免重复显示
    const uniqueProductsMap = new Map();
    products.forEach(p => {
      if (p._id) {
        uniqueProductsMap.set(p._id, p);
      }
    });
    const uniqueProducts = Array.from(uniqueProductsMap.values());
    
    const userGoodsItems = uniqueProducts.map((p) => {
      const inventory = reconcileDatabaseInventory(p, settlementRecords);
      const statusMeta = this.getGoodsStatusMeta(p, inventory);
      const { totalQuantity, remainingCount: remainQuantity } = inventory;
      const coverImage = Array.isArray(p.images) ? (p.images[0] || "") : "";
      
      return {
        id: p.id || p._id,
        title: `${p.role || ""} · ${p.series || ""}`.trim(),
        role: p.role || "-",
        owner: p.owner || "-",
        ip: p.ip || "-",
        totalQuantity,
        remainQuantity: remainQuantity > 0 ? remainQuantity : 0,
        pendingSoldQuantity: inventory.soldCount,
        settledQuantity: inventory.settledCount,
        type: p.customType || p.type || "-",
        series: p.series || "-",
        price: Number(p.price || 0),
        qualityLabel: p.quality === "flaw" ? "有瑕" : "无瑕",
        quality: p.quality || "clean",
        statusLabel: statusMeta.label,
        statusClass: statusMeta.className,
        statusKey: statusMeta.key || p.status,
        statusKeys: [
          p.status === "up" && remainQuantity > 0 ? "up" : "",
          p.status === "down" && remainQuantity > 0 ? "down" : "",
          inventory.soldCount > 0 ? "sold" : "",
          inventory.settledCount > 0 ? "settled" : ""
        ].filter(Boolean),
        canDown: p.status === "up" && remainQuantity > 0,
        hasSaleHistory: inventory.soldCount > 0 || inventory.settledCount > 0,
        coverImage,
        status: p.status
      };
    });
    const uniqueValues = (items) => Array.from(new Set(items.filter((item) => item && item !== "-")));
    const userGoodsCounts = {
      // 用户详情按库存“件数”展示，管理页 Tab 必须使用同一口径，不能按商品文档行数统计。
      all: userGoodsItems.reduce((sum, item) => sum + item.totalQuantity, 0),
      up: userGoodsItems.reduce((sum, item) => sum + (item.statusKeys.includes("up") ? item.remainQuantity : 0), 0),
      sold: userGoodsItems.reduce((sum, item) => sum + item.pendingSoldQuantity, 0),
      settled: userGoodsItems.reduce((sum, item) => sum + item.settledQuantity, 0),
      down: userGoodsItems.reduce((sum, item) => sum + (item.statusKeys.includes("down") ? item.remainQuantity : 0), 0)
    };
    this.setData({
      userGoodsItems,
      userGoodsCounts,
      userGoodsRoleOptions: ["角色", ...uniqueValues(userGoodsItems.map((item) => item.role))],
      userGoodsTypeOptions: ["类型", ...uniqueValues(userGoodsItems.map((item) => item.type))],
      userGoodsIpOptions: ["全部 IP", ...uniqueValues(userGoodsItems.map((item) => item.ip))],
      viewSubtitle: `${userGoodsCounts.all} 件`
    });
    this.applyUserGoodsFilter();
  },

  async handleBack() {
    if (this.data.isEditing) {
      this.cancelEdit();
      return;
    }
    if (this.data.currentView === "settlement") {
      this.setData({ currentView: "soldGoods", ...this.getViewCopy("soldGoods") });
      this.loadSoldItemsForCurrentUser().catch((error) => {
        console.warn("handleBack loadSoldItemsForCurrentUser:", error);
      });
      return;
    }
    if (this.data.currentView === "settlementUsers") {
      navigateAdminRoot("/admin/pages/stats/stats");
      return;
    }
    if (this.data.currentView === "settledDetail") {
      const returnView = this.data.settledDetailReturnView || "settledList";
      this.setData({ currentView: returnView, settledDetailReturnView: "", ...this.getViewCopy(returnView) });
      return;
    }
    if (this.data.currentView === "pendingItemDetail") {
      this.setData({ currentView: "pendingAnalysis", ...this.getViewCopy("pendingAnalysis") });
      return;
    }
    if (this.data.currentView === "pendingAnalysis" || this.data.currentView === "settlementDates") {
      this.setData({ currentView: "salesAnalysis", ...this.getViewCopy("salesAnalysis") });
      return;
    }
    if (this.data.currentView === "salesAnalysis") {
      this.setData({ currentView: "userDetail", ...this.getViewCopy("userDetail") });
      return;
    }
    if (this.data.currentView === "userGoods" || this.data.currentView === "soldGoods" || this.data.currentView === "settledList") {
      if (this.data.currentView === "settledList" && this.data.settledListReturnView === "settlementDates") {
        this.setData({
          currentView: "settlementDates",
          settledListReturnView: "",
          ...this.getViewCopy("settlementDates")
        });
        return;
      }
      if (this.data.currentView === "soldGoods" && this.data.settlementEntryFromStats) {
        this.setData({ currentView: "settlementUsers", currentUser: null, ...this.getViewCopy("settlementUsers") });
        await this.loadPendingSettlementUsers();
        return;
      }
      this.setData({
        currentView: "userDetail",
        ...this.getViewCopy("userDetail")
      });
      this.refreshCurrentUserDetailStats().catch((error) => {
        console.warn("handleBack refreshCurrentUserDetailStats:", error);
      });
      return;
    }
    this.setData({
      currentView: "userList",
      showRoleDropdown: false,
      showInactiveDropdown: false,
      currentUser: null,
      ...this.getViewCopy("userList")
    });
  },

  goGoodsDetail(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;

    wx.navigateTo({
      url: `/admin/pages/goods/detail/detail?id=${id}`
    });
  },

  handleUserGoodsCardTap(event) {
    if (this.data.userGoodsBatchMode) {
      this.toggleGoodsSelection(event);
      return;
    }
    this.goGoodsDetail(event);
  },

  handleEditProfile() {
    const user = this.data.currentUser;
    if (!user) return;
    this.setData({
      isEditing: true,
      editingField: "all",
      tempData: { nickname: user.nickname, contact: user.contact, rate: String(user.rate) },
      errors: { nickname: "", contact: "", rate: "" }
    });
  },

  startEdit(event) {
    const field = event.currentTarget.dataset.field;
    const user = this.data.currentUser;
    this.setData({
      isEditing: true,
      editingField: field,
      tempData: { nickname: user.nickname, contact: user.contact, rate: String(user.rate) },
      errors: { nickname: "", contact: "", rate: "" }
    });
  },

  cancelEdit() {
    this.setData({
      isEditing: false,
      editingField: null,
      tempData: { nickname: "", contact: "", rate: "" },
      errors: { nickname: "", contact: "", rate: "" }
    });
  },

  onInputChange(event) {
    const field = event.currentTarget.dataset.field;
    const value = event.detail.value;
    this.setData({ [`tempData.${field}`]: value, [`errors.${field}`]: "" });
  },

  clearEditContact() {
    this.setData({ "tempData.contact": "", "errors.contact": "" });
  },

  adjustEditRate(event) {
    const delta = Number(event.currentTarget.dataset.delta || 0);
    const current = Number(this.data.tempData.rate || 0);
    const next = Math.min(100, Math.max(1, Math.round(current + delta)));
    this.setData({ "tempData.rate": String(next), "errors.rate": "" });
  },

  async saveEdit() {
    const { editingField, tempData, currentUser } = this.data;
    if (!currentUser) return;
    let hasError = false;
    const errors = { nickname: "", contact: "", rate: "" };
    if (editingField === "all" || editingField === "nickname") {
      const nickname = tempData.nickname.trim();
      if (!nickname) {
        hasError = true;
        errors.nickname = "请填写用户昵称";
      } else if (nickname.length < 2 || !/^[\u4e00-\u9fa5A-Za-z0-9_]+$/.test(nickname)) {
        hasError = true;
        errors.nickname = "请输入2–20位中文、英文、数字或下划线";
      }
    }
    if (editingField === "all" || editingField === "contact") {
      const contact = tempData.contact.trim();
      if (contact && contact.length > 50) {
        hasError = true;
        errors.contact = "联系方式字数不能超过 50 个";
      } else if (contact && !/^1\d{10}$/.test(contact.replace(/\s/g, ""))) {
        hasError = true;
        errors.contact = "请输入正确的手机号码";
      }
    }
    if ((editingField === "all" || editingField === "rate") && currentUser.roleType === "consignment") {
      const rateNum = Number(tempData.rate);
      if (!Number.isInteger(rateNum) || rateNum < 1 || rateNum > 100) {
        hasError = true;
        errors.rate = "请填写 0-100";
      }
    }
    if (hasError) {
      this.setData({ errors });
      return;
    }
    await this.doSaveEdit();
  },

  async doSaveEdit() {
    const { tempData, currentUser } = this.data;
    try {
      this.clearPageError();
      const nextRateFraction = currentUser.roleType === "consignment"
        ? normalizeRateFraction(Number(tempData.rate || 0) / 100)
        : null;
      const previousRateFraction = currentUser.roleType === "consignment"
        ? getUserRateFraction(currentUser)
        : null;
      if (
        currentUser.roleType === "consignment" &&
        previousRateFraction !== null &&
        nextRateFraction !== null &&
        Math.abs(previousRateFraction - nextRateFraction) > 0.000001
      ) {
        const products = await this.fetchAll(PRODUCTS_COLLECTION);
        const ownedProducts = products.filter((item) => productBelongsToUser(item, currentUser));
        await Promise.all(
          ownedProducts.map(async (product) => {
            const pendingQty = Math.max(0, Number(product.soldCount || 0));
            if (!pendingQty) {
              return;
            }
            const nextBatches = ensurePendingSoldBatches(product, previousRateFraction);
            await dataAccessService.updateDocById(PRODUCTS_COLLECTION, product._id, {
              soldBatches: nextBatches,
              updatedAt: new Date()
            });
          })
        );
      }
      const updateData = {
        nickname: tempData.nickname.trim(),
        contactWechat: tempData.contact.trim(),
        updatedAt: new Date()
      };
      if (currentUser.roleType === "consignment") {
        updateData.platformRate = Number(tempData.rate || 0) / 100;
      }
      await usersRepository.adminUpdateUserProfile(currentUser.id, {
        nickname: updateData.nickname,
        contactWechat: updateData.contactWechat,
        platformRate: updateData.platformRate
      });
      if (!this.data._pageAlive) return;
      await addOperationLog({
        title: "编辑用户资料",
        target: currentUser.account || currentUser.id,
        type: "用户",
        note: `${updateData.nickname} · ${currentUser.roleType === "consignment" ? `抽成 ${tempData.rate}%` : "普通用户"}`
      });
      if (!this.data._pageAlive) return;
      wx.showToast({ title: "保存成功", icon: "success" });
      this.setData({
        isEditing: false,
        editingField: null,
        tempData: { nickname: "", contact: "", rate: "" },
        errors: { nickname: "", contact: "", rate: "" }
      });
      if (!this.data._pageAlive) return;
      await this.loadUsersFromDb();
      if (!this.data._pageAlive) return;
      const user = this.data.users.find((u) => u.id === currentUser.id) || null;
      this.setData({ currentUser: user });
    } catch (e) {
      const message = String((e && (e.userMessage || e.message)) || "").trim();
      if (e && (e.code === "NICKNAME_EXISTS" || e.code === "INVALID_NICKNAME")) {
        this.setData({
          errors: {
            ...this.data.errors,
            nickname: message || "昵称校验失败"
          }
        });
      }
      await addOperationLog({
        title: "编辑用户资料",
        target: currentUser.account || currentUser.id,
        type: "用户",
        note: formatFailureContext(e, tempData.nickname || currentUser.nickname || ""),
        success: false
      });
      if (!(e && (e.code === "NICKNAME_EXISTS" || e.code === "INVALID_NICKNAME"))) {
        this.handlePageError(e, "保存失败，请重试");
      }
      console.error("doSaveEdit error:", e);
    }
  },

  toggleConsignPermission() {
    const user = this.data.currentUser;
    if (!user) return;
    const newState = !user.canConsign;
    this.showDialog({
      type: newState ? "enableConsign" : "disableConsign",
      title: newState ? "开启寄售权限？" : "关闭寄售权限？",
      content: newState ? "确认开启该用户的寄售权限吗？" : "关闭后，该用户已上架商品将全部自动下架，确认关闭吗？",
      confirmText: newState ? "确认开启" : "确认关闭"
    });
  },

  async doToggleConsignPermission() {
    const user = this.data.currentUser;
    if (!user) return;
    const canConsign = !user.canConsign;
    let productsToUpdate = [];
    try {
      this.clearPageError();
      
      await usersRepository.adminToggleConsignPermission(user.id, canConsign);
      
      // 如果是关闭权限，需要将该用户所有已上架的商品下架
      if (!canConsign) {
        const allProducts = await this.fetchAll(PRODUCTS_COLLECTION);
        const userProducts = allProducts.filter((item) => productBelongsToUser(item, user));
        productsToUpdate = userProducts.filter((p) => {
          const totalQuantity = Number(p.totalQuantity || 0);
          const soldCount = Number(p.soldCount || 0);
          const remainingCount = Math.max(0, totalQuantity - soldCount - Number(p.settledCount || 0));
          return p.status === "up" && remainingCount > 0;
        });
        
        await Promise.all(
          productsToUpdate.map((item) =>
            dataAccessService.updateDocById(PRODUCTS_COLLECTION, item._id, {
              status: "down",
              updatedAt: new Date()
            })
          )
        );
      }
      
      await addOperationLog({
        title: canConsign ? "开启寄售权限" : "关闭寄售权限",
        target: user.account || user.id,
        type: "用户",
        note: user.nickname || (!canConsign && productsToUpdate.length ? ` · 同步下架 ${productsToUpdate.length} 个商品` : "")
      });
      this.setData({ showConfirmDialog: false });
      await this.loadUsersFromDb();
      const currentUser = this.data.users.find((u) => u.id === user.id) || null;
      this.setData({ currentUser });
      wx.showToast({ title: canConsign ? "已开启寄售权限" : "已关闭寄售权限", icon: "success" });
    } catch (e) {
      await addOperationLog({
        title: canConsign ? "开启寄售权限" : "关闭寄售权限",
        target: user.account || user.id,
        type: "用户",
        note: formatFailureContext(e, user.nickname || ""),
        success: false
      });
      this.handlePageError(e, "操作失败，请重试");
      console.error("doToggleConsignPermission error:", e);
    }
  },

  resetPassword() {
    this.showDialog({
      type: "resetPassword",
      title: "重置密码",
      content: "确定将该用户的密码重置为默认密码？",
      confirmText: "确认重置"
    });
  },

  startWechatUnbind() {
    const user = this.data.currentUser;
    if (!user) return;
    if (user.role === "admin") {
      wx.showToast({ title: "管理员账号不支持微信绑定操作", icon: "none" });
      return;
    }
    if (!user.isWechatBound) {
      wx.showToast({ title: "当前用户未绑定微信", icon: "none" });
      return;
    }
    if (!user.hasPassword) {
      wx.showToast({ title: "该用户尚未设置登录密码，解绑后将无法登录", icon: "none" });
      return;
    }
    this.setData({
      unbindReason: "",
      unbindReasonError: "",
      unbindSubmitting: false
    });
    this.showDialog({
      type: "unbindWechat",
      title: "解除微信绑定？",
      content: "解除后，该用户将无法继续使用原微信登录；账号资料、寄售商品和结算记录不会删除。",
      confirmText: "确认解绑"
    });
  },

  onUnbindReasonInput(event) {
    this.setData({
      unbindReason: String(event.detail.value || ""),
      unbindReasonError: ""
    });
  },

  async doUnbindWechat() {
    const user = this.data.currentUser;
    const reason = String(this.data.unbindReason || "").trim();
    if (!user || this.data.unbindSubmitting) return;
    if (!reason) {
      this.setData({ unbindReasonError: "请输入解除绑定原因" });
      return;
    }

    this.setData({ unbindSubmitting: true, unbindReasonError: "" });
    try {
      await usersRepository.adminUnbindWechat(user.id, reason);
      await addOperationLog({
        title: "解除微信绑定",
        target: `${user.publicId || user.id} · ${user.account || "-"}`,
        type: "用户",
        note: `${user.nickname || ""} · 原因：${reason}`
      });
      this.setData({
        showConfirmDialog: false,
        unbindSubmitting: false,
        unbindReason: "",
        unbindReasonError: "",
        currentUser: { ...user, isWechatBound: false }
      });
      wx.showToast({ title: "微信绑定已解除", icon: "success" });
      this.loadUsersFromDb().then(() => {
        if (!this.data._pageAlive) return;
        const currentUser = this.data.users.find((item) => item.id === user.id) || null;
        this.setData({ currentUser });
      }).catch((refreshError) => {
        console.warn("微信解绑成功后刷新用户列表失败", refreshError);
      });
    } catch (error) {
      await addOperationLog({
        title: "解除微信绑定",
        target: `${user.publicId || user.id} · ${user.account || "-"}`,
        type: "用户",
        note: formatFailureContext(error, `${user.nickname || ""} · 原因：${reason}`),
        success: false
      });
      this.setData({ unbindSubmitting: false });
      const message = String((error && (error.userMessage || error.message)) || "解绑失败，请稍后重试");
      wx.showToast({ title: message, icon: "none" });
    }
  },

  async doResetPassword() {
    const user = this.data.currentUser;
    const currentSession = require("../../../utils/session").getSession();
    if (!user) return;
    try {
      this.clearPageError();
      if (!currentSession || currentSession.role !== "admin") {
        wx.showToast({ title: "管理员登录态已失效，请重新登录", icon: "none" });
        return;
      }
      await authService.adminResetPassword(currentSession.userId, user.id, "123456");
      if (!this.data._pageAlive) return;
      await addOperationLog({
        title: "重置用户密码",
        target: user.account || user.id,
        type: "用户",
        note: user.nickname || ""
      });
      this.setData({ showConfirmDialog: false });
      wx.showToast({ title: "重置密码成功", icon: "success" });
    } catch (e) {
      await addOperationLog({
        title: "重置用户密码",
        target: user.account || user.id,
        type: "用户",
        note: formatFailureContext(e, user.nickname || ""),
        success: false
      });
      this.handlePageError(e, "重置失败，请重试");
      console.error("doResetPassword error:", e);
    }
  },

  showDialog({ type, title, content, confirmText }) {
    this.setData({
      showConfirmDialog: true,
      dialogType: type,
      dialogTitle: title,
      dialogContent: content,
      dialogConfirmText: confirmText
    });
  },

  closeDialog() {
    if (this.data.unbindSubmitting) return;
    this.setData({ showConfirmDialog: false });
  },

  async confirmDialog() {
    const { dialogType } = this.data;
    if (dialogType === "disableConsign" || dialogType === "enableConsign") return this.doToggleConsignPermission();
    if (dialogType === "resetPassword") return this.doResetPassword();
    if (dialogType === "unbindWechat") return this.doUnbindWechat();
    if (dialogType === "deleteUser") return this.doDeleteCurrentUser();
  },

  toggleRoleDropdown() {
    this.setData({
      showRoleDropdown: !this.data.showRoleDropdown,
      showInactiveDropdown: false
    });
  },

  selectRoleFilter(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({ selectedRoleIndex: index, showRoleDropdown: false });
    this.applyRoleFilter();
  },

  toggleInactiveDropdown() {
    this.setData({
      showInactiveDropdown: !this.data.showInactiveDropdown,
      showRoleDropdown: false
    });
  },

  selectInactiveFilter(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      selectedInactiveIndex: index,
      showInactiveDropdown: false
    });
    this.applyRoleFilter();
  },

  toggleMultiSelect() {
    if (this.data.multiSelect) {
      this.setData({
        multiSelect: false,
        selectedUserIds: [],
        allSelectableChecked: false
      });
      this.applyRoleFilter();
      return;
    }
    this.setData({
      multiSelect: true,
      showRoleDropdown: false,
      showInactiveDropdown: false
    });
    this.applyRoleFilter();
  },

  toggleUserSelectionById(userId) {
    const target = this.data.filteredUsers.find((item) => item.id === userId);
    if (!target || !target.selectable) {
      wx.showToast({
        title: "当前用户不可删除",
        icon: "none"
      });
      return;
    }

    const selectedSet = new Set(this.data.selectedUserIds);
    if (selectedSet.has(userId)) {
      selectedSet.delete(userId);
    } else {
      selectedSet.add(userId);
    }

    this.setData({
      selectedUserIds: Array.from(selectedSet)
    });
    this.applyRoleFilter();
  },

  toggleSelectAllUsers() {
    const selectableIds = this.data.filteredUsers.filter((item) => item.selectable).map((item) => item.id);
    if (!selectableIds.length) {
      wx.showToast({
        title: "当前列表没有可选用户",
        icon: "none"
      });
      return;
    }

    if (this.data.allSelectableChecked) {
      const remaining = this.data.selectedUserIds.filter((id) => !selectableIds.includes(id));
      this.setData({
        selectedUserIds: remaining
      });
    } else {
      const merged = Array.from(new Set(this.data.selectedUserIds.concat(selectableIds)));
      this.setData({
        selectedUserIds: merged
      });
    }

    this.applyRoleFilter();
  },

  deleteCurrentUser() {
    const user = this.data.currentUser;
    if (!user || !canDeleteUser(user)) {
      wx.showToast({ title: "当前用户不可删除", icon: "none" });
      return;
    }
    this.showDialog({
      type: "deleteUser",
      title: "删除账号",
      content: "确定要永久删除该用户账号吗？",
      confirmText: "确认删除"
    });
  },

  async doDeleteCurrentUser() {
    const user = this.data.currentUser;
    if (!user) return;
    try {
      const allProducts = await this.fetchAll(PRODUCTS_COLLECTION);
      const relatedProducts = allProducts.filter((item) => productBelongsToUser(item, user));
      await Promise.all(relatedProducts.map((item) => dataAccessService.removeDocById(PRODUCTS_COLLECTION, item._id)));
      await usersRepository.adminDeleteUsers([user.id]);
      await addOperationLog({ title: "删除用户账号", target: user.account || user.id, type: "用户", note: `${user.nickname || ""} · 删除关联商品 ${relatedProducts.length} 个` });
      wx.showToast({ title: "账号已删除", icon: "success" });
      this.setData({ showConfirmDialog: false, currentView: "userList", currentUser: null, ...this.getViewCopy("userList") });
      await this.loadUsersFromDb();
    } catch (error) {
      this.handlePageError(error, "删除失败，请重试");
    }
  },

  onKeywordInput(event) {
    const nextValue = event.detail.value || "";
    if (this.data.currentView === "userGoods" || this.data.currentView === "userGoodsFilters") {
      this.setData({ userGoodsKeyword: nextValue });
      return;
    }
    this.setData({ userListKeyword: nextValue });
  },

  handleSearch() {
    this.setData({
      showRoleDropdown: false,
      showInactiveDropdown: false
    });
    if (this.data.currentView === "userGoods" || this.data.currentView === "userGoodsFilters") {
      this.applyUserGoodsFilter();
      return;
    }
    this.applyRoleFilter();
  },

  clearKeyword() {
    if (this.data.currentView === "userGoods" || this.data.currentView === "userGoodsFilters") {
      this.setData({
        userGoodsKeyword: "",
        showRoleDropdown: false,
        showInactiveDropdown: false
      });
      this.applyUserGoodsFilter();
      return;
    }
    this.setData({
      userListKeyword: "",
      showRoleDropdown: false,
      showInactiveDropdown: false
    });
    this.applyRoleFilter();
  },

  async handleBatchDeleteUsers() {
    if (!this.data.selectedUserIds.length) {
      wx.showToast({
        title: "请先选择用户",
        icon: "none"
      });
      return;
    }

    const selectedUsers = this.data.users.filter((item) => this.data.selectedUserIds.includes(item.id));

    wx.showModal({
      title: "确认删除",
      content: `确认删除所选 ${selectedUsers.length} 个用户吗？删除后不可恢复，历史结算数据将保留用于统计。`,
      success: async ({ confirm }) => {
        if (!confirm) {
          return;
        }

        try {
          const allProducts = await this.fetchAll(PRODUCTS_COLLECTION);
          const relatedProducts = allProducts.filter((item) => this.data.selectedUserIds.includes(item.ownerUserId));

          await Promise.all(relatedProducts.map((item) => dataAccessService.removeDocById(PRODUCTS_COLLECTION, item._id)));
          await usersRepository.adminDeleteUsers(this.data.selectedUserIds);
          await addOperationLog({
            title: "批量删除用户",
            target: `${this.data.selectedUserIds.length} 个用户`,
            type: "用户",
            note: `${selectedUsers.map((item) => item.account || item.nickname).slice(0, 5).join("、")}${relatedProducts.length ? ` · 同步删除 ${relatedProducts.length} 个关联商品` : ""}`
          });
          wx.showToast({
            title: "删除成功",
            icon: "success"
          });
          this.setData({
            multiSelect: false,
            selectedUserIds: [],
            allSelectableChecked: false
          });
          await this.loadUsersFromDb();
        } catch (error) {
          await addOperationLog({
            title: "批量删除用户",
            target: `${this.data.selectedUserIds.length} 个用户`,
            type: "用户",
            note: formatFailureContext(error, selectedUsers.map((item) => item.account || item.nickname).slice(0, 5).join("、")),
            success: false
          });
          this.handlePageError(error, "删除失败，请重试");
        }
      }
    });
  },

  async loadSoldItemsForCurrentUser() {
    const user = this.data.currentUser;
    if (!user) return;
    try {
      this.clearPageError();
      const [products, settlementRecords] = await Promise.all([
        productsRepository.getAllProducts(),
        this.fetchAll(SETTLEMENT_RECORDS_COLLECTION, null, { _id: true, settlementItems: true })
      ]);
      const soldItems = products
        .filter((product) => productBelongsToUser(product, user) && Array.isArray(product.soldBatches) && product.soldBatches.length > 0)
        .flatMap((product) => buildDatabasePendingSettlementItems(
          product,
          settlementRecords,
          getUserRateFraction(user)
        ));
      const pendingSettlementCount = soldItems.reduce((sum, item) => sum + Number(item.soldQty || 0), 0);
      const nextCurrentUser = {
        ...this.data.currentUser,
        pendingSettlementCount,
        soldCount: pendingSettlementCount + Number(this.data.currentUser.settledGoodsCount || 0)
      };
      const users = (this.data.users || []).map((item) => (
        item.id === nextCurrentUser.id ? { ...item, pendingSettlementCount, soldCount: nextCurrentUser.soldCount } : item
      ));
      this.setData({
        soldItems,
        users,
        currentUser: nextCurrentUser,
        soldGoodsExpanded: false,
        soldSummaryExpanded: true
      });
      this.recalcSoldSummary();
    } catch (e) {
      this.handlePageError(e, "待结算商品加载失败");
      this.setData({ soldItems: [], selectedSoldCount: 0, soldTotalPayable: "0.00", soldTotalActualIncome: "0.00", soldTotalSpreadText: "+ ¥0.00", soldTotalSpreadClass: "money-text-positive" });
    }
  },

  async deleteSoldItem(event) {
    const rowKey = event.currentTarget.dataset.id;
    const item = this.data.soldItems.find((i) => i.rowKey === rowKey);
    if (!item) {
      wx.showToast({ title: "未找到商品", icon: "none" });
      return;
    }
    const isAlreadyListed = item.productStatus === "up";

    wx.showModal({
      title: isAlreadyListed ? "恢复商品数量" : "恢复商品为已上架",
      content: isAlreadyListed
        ? `确认将「${item.title}」从待结算中删除吗？待结算售出记录将被撤销，可售数量增加 ${item.soldQty} 件，状态保持已上架。`
        : `确认将「${item.title}」从待结算中删除并恢复为已上架吗？该商品的待结算售出记录将被撤销。`,
      success: async ({ confirm }) => {
        if (!confirm) return;
        try {
          wx.showLoading({ title: "恢复中", mask: true });
          const updated = await productsRepository.restorePendingSaleBatch(
            item.id,
            item.batchIndex,
            item.soldQty,
            item.settledQty
          );
          if (!updated) throw new Error("未找到对应商品，待结算记录未撤销");
          await this.loadSoldItemsForCurrentUser();
          wx.showToast({ title: isAlreadyListed ? "数量已恢复" : "已恢复上架", icon: "success" });
        } catch (error) {
          const reason = String((error && (error.message || error.errMsg)) || "").trim();
          this.handlePageError(error, reason || "商品恢复失败，请重试");
        } finally {
          wx.hideLoading();
        }
      }
    });
  },

  toggleSoldItem(event) {
    const rowKey = event.currentTarget.dataset.id;
    const soldItems = this.data.soldItems.map((item) => (item.rowKey === rowKey ? { ...item, selected: !item.selected } : item));
    this.setData({ soldItems });
    this.recalcSoldSummary();
  },

  toggleSoldAll() {
    const { soldItems } = this.data;
    const allSelected = soldItems.length > 0 && soldItems.every((item) => item.selected);
    this.setData({ soldItems: soldItems.map((item) => ({ ...item, selected: !allSelected })) });
    this.recalcSoldSummary();
  },

  toggleSoldGoodsExpanded() {
    this.setData({ soldGoodsExpanded: !this.data.soldGoodsExpanded });
  },

  toggleSoldSummary() {
    this.setData({ soldSummaryExpanded: !this.data.soldSummaryExpanded });
  },

  handleSettleSubmit() {
    if (this.data.submitting) {
      return;
    }
    const selectedItems = this.data.soldItems.filter((item) => item.selected);
    if (!selectedItems.length) {
      wx.showToast({ title: "请先选择商品", icon: "none" });
      return;
    }
    const settlementGross = selectedItems.reduce((sum, item) => sum + item.price * item.soldQty, 0);
    const settlementCommission = selectedItems.reduce((sum, item) => sum + item.price * item.soldQty * item.rateFraction, 0);
    const settlementActualIncome = selectedItems.reduce((sum, item) => sum + Number(item.saleAmount != null ? item.saleAmount : item.price * item.soldQty), 0);
    const draftCreatedAt = new Date();
    this.setData({
      settlementItems: selectedItems.map((item) => ({
        ...item,
        rateFraction: normalizeRateFraction(item.rateFraction),
        rate: Number(item.rate || 0),
        totalPrice: item.price * item.soldQty,
        saleAmount: Number(item.saleAmount != null ? item.saleAmount : item.price * item.soldQty),
        saleAmountText: fmt2(item.saleAmount != null ? item.saleAmount : item.price * item.soldQty),
        payableAmount: calcPayableAmount(item.price, item.soldQty, item.rateFraction),
        payableText: fmt2(calcPayableAmount(item.price, item.soldQty, item.rateFraction))
      })),
      settlementGross: fmt2(settlementGross),
      settlementCommission: fmt2(settlementCommission),
      settlementPayable: fmt2(settlementGross - settlementCommission),
      settlementActualIncome: fmt2(settlementActualIncome),
      settlementSpreadText: `${settlementActualIncome - settlementGross < 0 ? "−" : "+"} ¥${fmt2(Math.abs(settlementActualIncome - settlementGross))}`,
      settlementSpreadClass: settlementActualIncome - settlementGross < 0 ? "money-text-negative" : "money-text-positive",
      settlementVouchers: [],
      settlementDraftNo: buildDraftSettlementNo(this.data.currentUser, draftCreatedAt),
      settlementDraftCreatedAt: draftCreatedAt.toISOString(),
      currentView: "settlement",
      ...this.getViewCopy("settlement")
    });
  },

  onSettlementIncomeInput(event) {
    const settlementActualIncome = event.detail.value || "";
    const spread = Number(settlementActualIncome || 0) - Number(this.data.settlementGross || 0);
    this.setData({
      settlementActualIncome,
      settlementSpreadText: `${spread < 0 ? "−" : "+"} ¥${fmt2(Math.abs(spread))}`,
      settlementSpreadClass: spread < 0 ? "money-text-negative" : "money-text-positive"
    });
  },

  setDataAsync(nextData) {
    return new Promise((resolve) => {
      this.setData(nextData, resolve);
    });
  },

  async resolvePosterImagePath(imageUrl) {
    const src = String(imageUrl || "").trim();
    if (!src) {
      return "";
    }
    this._posterImageCache = this._posterImageCache || {};
    if (this._posterImageCache[src]) {
      return this._posterImageCache[src];
    }

    let resolved = src;
    if (/^cloud:\/\//i.test(src)) {
      const res = await wx.cloud.getTempFileURL({ fileList: [src] });
      const tempFile = (res.fileList || [])[0];
      if (!tempFile || tempFile.status !== 0 || !tempFile.tempFileURL) {
        throw new Error("图片加载失败");
      }
      resolved = tempFile.tempFileURL;
    }

    if (/^https?:\/\//i.test(resolved)) {
      resolved = await new Promise((resolve, reject) => {
        wx.downloadFile({
          url: resolved,
          success: (res) => {
            if (res.statusCode >= 200 && res.statusCode < 300 && res.tempFilePath) {
              resolve(res.tempFilePath);
              return;
            }
            reject(new Error("图片下载失败"));
          },
          fail: () => reject(new Error("图片下载失败"))
        });
      });
    }

    this._posterImageCache[src] = resolved;
    return resolved;
  },

  splitSettlementPosterPages(items = []) {
    const source = Array.isArray(items) ? items : [];
    if (!source.length) {
      return [];
    }
    const pages = [];
    const firstPageItems = source.slice(0, POSTER_FIRST_PAGE_LIMIT);
    const remainItems = source.slice(POSTER_FIRST_PAGE_LIMIT);

    pages.push({
      items: firstPageItems,
      showSummary: remainItems.length === 0,
      showFooter: remainItems.length === 0
    });

    for (let index = 0; index < remainItems.length; index += POSTER_NEXT_PAGE_LIMIT) {
      const chunk = remainItems.slice(index, index + POSTER_NEXT_PAGE_LIMIT);
      pages.push({
        items: chunk,
        showSummary: index + POSTER_NEXT_PAGE_LIMIT >= remainItems.length,
        showFooter: index + POSTER_NEXT_PAGE_LIMIT >= remainItems.length
      });
    }

    return pages.map((page, index) => ({
      ...page,
      pageNo: index + 1,
      totalPages: pages.length
    }));
  },

  buildSettlementPosterMeta() {
    const user = this.data.currentUser || {};
    const now = this.data.settlementDraftCreatedAt || Date.now();
    const settlementItems = Array.isArray(this.data.settlementItems) ? this.data.settlementItems : [];
    const rateSet = Array.from(new Set(
      settlementItems
        .map((item) => Number(item.rate))
        .filter((rate) => Number.isFinite(rate))
        .map((rate) => rate.toFixed(rate % 1 === 0 ? 0 : 2))
    ));
    const commissionLabel = rateSet.length === 1 ? `平台抽成（${rateSet[0]}%）` : "平台抽成";
    return {
      platformName: "谷圈星社",
      englishTitle: "CONSIGNMENT SETTLEMENT",
      chineseTitle: "寄售结算单",
      orderNo: this.data.settlementDraftNo || buildDraftSettlementNo(user, now),
      userName: user.nickname || user.name || "寄售用户",
      userIdText: `UID ${user.id || user._id || user.account || "-"}`,
      dateText: formatDateLabel(now),
      timeText: formatDateTimeLabel(now),
      grossText: fmt2(this.data.settlementGross),
      commissionText: fmt2(this.data.settlementCommission),
      payableText: fmt2(this.data.settlementPayable),
      commissionLabel
    };
  },

  getPosterCanvasHeight(pageInfo) {
    const itemCount = (pageInfo.items || []).length;
    const headerHeight = pageInfo.pageNo === 1 ? 370 : 248;
    const rowHeight = 112;
    const summaryHeight = pageInfo.showSummary ? 208 : 0;
    const footerHeight = pageInfo.showFooter ? 92 : 38;
    return Math.max(860, headerHeight + itemCount * rowHeight + summaryHeight + footerHeight);
  },

  drawRoundedRectPath(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  },

  fillRoundedRect(ctx, x, y, width, height, radius, color) {
    ctx.save();
    this.drawRoundedRectPath(ctx, x, y, width, height, radius);
    ctx.setFillStyle(color);
    ctx.fill();
    ctx.restore();
  },

  strokeRoundedRect(ctx, x, y, width, height, radius, color, lineWidth = 1) {
    ctx.save();
    this.drawRoundedRectPath(ctx, x, y, width, height, radius);
    ctx.setStrokeStyle(color);
    ctx.setLineWidth(lineWidth);
    ctx.stroke();
    ctx.restore();
  },

  truncateCanvasText(ctx, text, maxWidth) {
    const content = String(text || "");
    if (!content) {
      return "";
    }
    if (ctx.measureText(content).width <= maxWidth) {
      return content;
    }
    let output = content;
    while (output.length > 0 && ctx.measureText(`${output}...`).width > maxWidth) {
      output = output.slice(0, -1);
    }
    return `${output}...`;
  },

  drawCanvasTextPair(ctx, label, value, leftX, rightX, y, options = {}) {
    const {
      labelColor = "#8d806d",
      valueColor = "#373737",
      labelSize = 14,
      valueSize = 15,
      valueMaxWidth = 240
    } = options;
    ctx.setTextAlign("left");
    ctx.setFillStyle(labelColor);
    ctx.setFontSize(labelSize);
    ctx.fillText(label, leftX, y);
    ctx.setTextAlign("right");
    ctx.setFillStyle(valueColor);
    ctx.setFontSize(valueSize);
    ctx.fillText(this.truncateCanvasText(ctx, value, valueMaxWidth), rightX, y);
  },

  drawSettlementPosterCover(ctx, item, imagePath, x, y, size) {
    if (imagePath) {
      try {
        ctx.save();
        this.drawRoundedRectPath(ctx, x, y, size, size, 14);
        ctx.clip();
        ctx.drawImage(imagePath, x, y, size, size);
        ctx.restore();
        return;
      } catch (error) {
        try {
          ctx.restore();
        } catch (e) {}
      }
    }

    const gradient = ctx.createLinearGradient(x, y, x + size, y + size);
    gradient.addColorStop(0, "#d7b4ff");
    gradient.addColorStop(1, "#87c8ff");
    this.fillRoundedRect(ctx, x, y, size, size, 14, gradient);
    ctx.setFillStyle("#ffffff");
    ctx.setFontSize(22);
    ctx.setTextAlign("center");
    ctx.setTextBaseline("middle");
    const fallback = String((item.title || item.series || "谷").trim()).slice(0, 2);
    ctx.fillText(fallback || "谷", x + size / 2, y + size / 2);
    ctx.setTextAlign("left");
    ctx.setTextBaseline("alphabetic");
  },

  async renderSettlementPosterPage(pageInfo, meta, localImageMap) {
    const canvasHeight = this.getPosterCanvasHeight(pageInfo);
    await this.setDataAsync({
      posterCanvasWidth: POSTER_CANVAS_WIDTH,
      posterCanvasHeight: canvasHeight
    });

    const ctx = wx.createCanvasContext("settlementPosterCanvas", this);
    ctx.setFillStyle("#f7f3eb");
    ctx.fillRect(0, 0, POSTER_CANVAS_WIDTH, canvasHeight);
    const bg = ctx.createLinearGradient(0, 0, POSTER_CANVAS_WIDTH, canvasHeight);
    bg.addColorStop(0, "rgba(255,255,255,0.28)");
    bg.addColorStop(1, "rgba(244,236,224,0.08)");
    ctx.setFillStyle(bg);
    ctx.fillRect(0, 0, POSTER_CANVAS_WIDTH, canvasHeight);

    const cardX = (POSTER_CANVAS_WIDTH - POSTER_CARD_WIDTH) / 2;
    const cardY = 22;
    const cardHeight = canvasHeight - 44;
    this.fillRoundedRect(ctx, cardX, cardY, POSTER_CARD_WIDTH, cardHeight, 8, "#fffdfa");
    this.strokeRoundedRect(ctx, cardX, cardY, POSTER_CARD_WIDTH, cardHeight, 8, "rgba(216, 204, 184, 0.9)", 1);

    let cursorY = cardY + POSTER_PADDING;
    const leftX = cardX + 30;
    const rightX = cardX + POSTER_CARD_WIDTH - 30;

    ctx.setFillStyle("#313131");
    ctx.setTextAlign("center");
    ctx.setFontSize(28);
    ctx.fillText(meta.platformName, cardX + POSTER_CARD_WIDTH / 2, cursorY);
    cursorY += 34;

    ctx.setFillStyle("#b3a793");
    ctx.setFontSize(11);
    ctx.fillText(meta.englishTitle, cardX + POSTER_CARD_WIDTH / 2, cursorY);
    cursorY += 34;

    ctx.setFillStyle("#434343");
    ctx.setFontSize(18);
    ctx.fillText(pageInfo.pageNo === 1 ? meta.chineseTitle : "寄售结算单 · 续页", cardX + POSTER_CARD_WIDTH / 2, cursorY);
    cursorY += 24;

    if (pageInfo.totalPages > 1) {
      ctx.setFillStyle("#b7ab96");
      ctx.setFontSize(11);
      ctx.fillText(`第 ${pageInfo.pageNo} 张 / 共 ${pageInfo.totalPages} 张`, cardX + POSTER_CARD_WIDTH / 2, cursorY);
      cursorY += 22;
    } else {
      cursorY += 4;
    }

    ctx.setStrokeStyle("#d9cebf");
    ctx.setLineWidth(1);
    ctx.setLineDash([4, 4], 0);
    ctx.beginPath();
    ctx.moveTo(leftX, cursorY);
    ctx.lineTo(rightX, cursorY);
    ctx.stroke();
    ctx.setLineDash([], 0);
    cursorY += 28;

    if (pageInfo.pageNo === 1) {
      const infoRows = [
        ["结算单号", meta.orderNo],
        ["寄售用户", meta.userName],
        ["结算日期", meta.dateText]
      ];
      infoRows.forEach(([label, value]) => {
        this.drawCanvasTextPair(ctx, label, value, leftX, rightX, cursorY, {
          labelColor: "#897c68",
          valueColor: "#343434",
          labelSize: 14,
          valueSize: 15,
          valueMaxWidth: 260
        });
        cursorY += 34;
      });

      ctx.setStrokeStyle("#d9cebf");
      ctx.setLineDash([4, 4], 0);
      ctx.beginPath();
      ctx.moveTo(leftX, cursorY - 10);
      ctx.lineTo(rightX, cursorY - 10);
      ctx.stroke();
      ctx.setLineDash([], 0);
      cursorY += 24;
    } else {
      this.drawCanvasTextPair(ctx, "结算单号", meta.orderNo, leftX, rightX, cursorY, {
        labelColor: "#8d806d",
        valueColor: "#343434",
        labelSize: 13,
        valueSize: 14,
        valueMaxWidth: 250
      });
      cursorY += 24;
      this.drawCanvasTextPair(ctx, "寄售用户", meta.userName, leftX, rightX, cursorY, {
        labelColor: "#8d806d",
        valueColor: "#343434",
        labelSize: 13,
        valueSize: 14,
        valueMaxWidth: 250
      });
      cursorY += 30;
    }

    ctx.setFillStyle("#b3a793");
    ctx.setTextAlign("left");
    ctx.setFontSize(13);
    ctx.fillText("商品 · 名称 / 类型", leftX, cursorY);
    ctx.setTextAlign("right");
    ctx.fillText("抽成后金额", rightX, cursorY);
    cursorY += 20;

    const thumbSize = 64;
    (pageInfo.items || []).forEach((item, index) => {
      if (index > 0) {
        ctx.setStrokeStyle("#efe4d3");
        ctx.setLineWidth(1);
        ctx.setLineDash([2, 2], 0);
        ctx.beginPath();
        ctx.moveTo(leftX, cursorY);
        ctx.lineTo(rightX, cursorY);
        ctx.stroke();
        ctx.setLineDash([], 0);
        cursorY += 18;
      }

      const imagePath = localImageMap[item.rowKey] || "";
      this.drawSettlementPosterCover(ctx, item, imagePath, leftX, cursorY, thumbSize);

      const titleX = leftX + thumbSize + 16;
      const titleWidth = 220;
      ctx.setFillStyle("#3a3a3a");
      ctx.setTextAlign("left");
      ctx.setFontSize(16);
      ctx.fillText(this.truncateCanvasText(ctx, item.title || "-", titleWidth), titleX, cursorY + 18);

      ctx.setFillStyle("#938670");
      ctx.setFontSize(13);
      ctx.fillText(this.truncateCanvasText(ctx, item.type || "-", titleWidth), titleX, cursorY + 42);

      ctx.setFillStyle("#a89881");
      ctx.setFontSize(12);
      ctx.fillText(`标价 ¥${fmt2(item.price)} · 数量 ${item.soldQty || 1}`, titleX + 104, cursorY + 42);

      ctx.setFillStyle("#343434");
      ctx.setTextAlign("right");
      ctx.setFontSize(17);
      ctx.fillText(`¥${fmt2(item.payableAmount != null ? item.payableAmount : item.totalPrice)}`, rightX, cursorY + 18);

      cursorY += 82;
    });

    if (pageInfo.showSummary) {
      cursorY += 20;
      ctx.setStrokeStyle("#d9cebf");
      ctx.setLineDash([4, 4], 0);
      ctx.beginPath();
      ctx.moveTo(leftX, cursorY);
      ctx.lineTo(rightX, cursorY);
      ctx.stroke();
      ctx.setLineDash([], 0);
      cursorY += 34;

      const summaryRows = [
        ["商品总额（寄售价）", `¥${meta.grossText}`],
        [meta.commissionLabel || "平台抽成", `-¥${meta.commissionText}`]
      ];
      summaryRows.forEach(([label, value]) => {
        this.drawCanvasTextPair(ctx, label, value, leftX, rightX, cursorY, {
          labelColor: "#6f6558",
          valueColor: "#5a5248",
          labelSize: 15,
          valueSize: 15,
          valueMaxWidth: 180
        });
        cursorY += 34;
      });

      ctx.setStrokeStyle("#d9cebf");
      ctx.setLineDash([4, 4], 0);
      ctx.beginPath();
      ctx.moveTo(leftX, cursorY - 8);
      ctx.lineTo(rightX, cursorY - 8);
      ctx.stroke();
      ctx.setLineDash([], 0);
      cursorY += 34;

      ctx.setFillStyle("#2f2f2f");
      ctx.setFontSize(18);
      ctx.setTextAlign("left");
      ctx.fillText("应付寄售用户", leftX, cursorY);

      ctx.setFillStyle("#ef617b");
      ctx.setTextAlign("right");
      ctx.setFontSize(29);
      ctx.fillText(`¥${meta.payableText}`, rightX, cursorY);
      cursorY += 36;
    }

    if (pageInfo.showFooter) {
      cursorY += 18;
    } else {
      cursorY += 8;
    }

    ctx.setFillStyle("#bcaf99");
    ctx.setFontSize(11);
    ctx.setTextAlign("center");
    ctx.fillText(`${meta.timeText}  ·  ${meta.orderNo}  ·  谷圈星社`, cardX + POSTER_CARD_WIDTH / 2, cursorY);

    await new Promise((resolve) => ctx.draw(false, resolve));

    return new Promise((resolve, reject) => {
      wx.canvasToTempFilePath(
        {
          canvasId: "settlementPosterCanvas",
          width: POSTER_CANVAS_WIDTH,
          height: canvasHeight,
          destWidth: POSTER_CANVAS_WIDTH * 2,
          destHeight: canvasHeight * 2,
          fileType: "png",
          quality: 1,
          success: (res) => resolve(res.tempFilePath),
          fail: reject
        },
        this
      );
    }).catch(() => {
      return new Promise((resolve, reject) => {
        wx.canvasToTempFilePath(
          {
            canvasId: "settlementPosterCanvas",
            width: POSTER_CANVAS_WIDTH,
            height: canvasHeight,
            fileType: "png",
            quality: 1,
            success: (res) => resolve(res.tempFilePath),
            fail: reject
          },
          this
        );
      });
    });
  },

  async generateSettlementPoster() {
    const items = this.data.settlementItems || [];
    if (!items.length) {
      wx.showToast({ title: "请先选择待结算商品", icon: "none" });
      return;
    }
    if (this.data.generatingSettlementPoster) {
      return;
    }

    this.clearPageError();
    await this.setDataAsync({ generatingSettlementPoster: true });
    wx.showLoading({ title: "生成中...", mask: true });

    try {
      const pages = this.splitSettlementPosterPages(items);
      const meta = this.buildSettlementPosterMeta();
      const localImageMap = {};

      await Promise.all(
        items.map(async (item) => {
          if (!item.coverImage) {
            return;
          }
          try {
            localImageMap[item.rowKey] = await this.resolvePosterImagePath(item.coverImage);
          } catch (error) {
            localImageMap[item.rowKey] = "";
          }
        })
      );

      const posterImages = [];
      for (const pageInfo of pages) {
        const filePath = await this.renderSettlementPosterPage(pageInfo, meta, localImageMap);
        posterImages.push(filePath);
      }

      await this.setDataAsync({
        showSettlementPosterPreview: true,
        settlementPosterImages: posterImages,
        settlementPosterCurrent: 0,
        settlementPosterOrderNo: meta.orderNo,
        settlementPosterDateText: meta.dateText
      });
    } catch (error) {
      console.error("generateSettlementPoster error:", error);
      this.handlePageError(error, "图片生成失败，请重试");
      wx.showToast({ title: "图片生成失败，请重试", icon: "none" });
    } finally {
      wx.hideLoading();
      await this.setDataAsync({ generatingSettlementPoster: false });
    }
  },

  closeSettlementPosterPreview() {
    this.setData({ showSettlementPosterPreview: false });
  },

  onSettlementPosterChange(event) {
    this.setData({ settlementPosterCurrent: Number(event.detail.current || 0) });
  },

  previewCurrentSettlementPoster() {
    const images = this.data.settlementPosterImages || [];
    if (!images.length) {
      return;
    }
    const current = images[this.data.settlementPosterCurrent] || images[0];
    wx.previewImage({
      current,
      urls: images
    });
  },

  saveImageToAlbum(filePath) {
    return new Promise((resolve, reject) => {
      wx.saveImageToPhotosAlbum({
        filePath,
        success: resolve,
        fail: (error) => {
          reject(error || new Error("保存图片失败"));
        }
      });
    });
  },

  ensureAlbumPermissionBySaveAttempt(filePath) {
    return this.saveImageToAlbum(filePath).catch((error) => {
      const errMsg = String((error && error.errMsg) || (error && error.message) || "");
      if (!/auth deny|auth denied|deny|permission|photosalbum/i.test(errMsg)) {
        throw new Error("保存图片失败");
      }

      return new Promise((resolve, reject) => {
        wx.showModal({
          title: "需要相册权限",
          content: "保存图片需要开启相册写入权限，是否前往设置？",
          confirmText: "去设置",
          success: ({ confirm }) => {
            if (!confirm) {
              reject(new Error("未开启相册权限"));
              return;
            }

            wx.openSetting({
              success: (settingRes) => {
                if (settingRes.authSetting && settingRes.authSetting["scope.writePhotosAlbum"]) {
                  this.saveImageToAlbum(filePath)
                    .then(resolve)
                    .catch(() => reject(new Error("保存图片失败")));
                } else {
                  reject(new Error("未开启相册权限"));
                }
              },
              fail: () => reject(new Error("无法打开权限设置"))
            });
          },
          fail: () => reject(new Error("权限校验失败"))
        });
      });
    });
  },

  async saveSettlementPosterImages() {
    const images = this.data.settlementPosterImages || [];
    if (!images.length) {
      return;
    }

    wx.showLoading({ title: "保存中...", mask: true });
    let savedCount = 0;
    try {
      const [firstImage, ...restImages] = images;
      await this.ensureAlbumPermissionBySaveAttempt(firstImage);
      savedCount += 1;

      for (const filePath of restImages) {
        await this.saveImageToAlbum(filePath);
        savedCount += 1;
      }
      wx.showToast({
        title: savedCount > 1 ? `已保存 ${savedCount} 张结算图片` : "已保存到相册",
        icon: "success"
      });
    } catch (error) {
      const errMsg = String((error && (error.errMsg || error.message)) || "");
      if (/相册权限|未开启相册权限|权限|auth deny|auth denied/i.test(errMsg)) {
        wx.showToast({ title: "未开启相册权限", icon: "none" });
      } else if (savedCount > 0) {
        wx.showToast({ title: "部分图片保存失败，请重试", icon: "none" });
      } else {
        wx.showToast({ title: "保存失败，请重试", icon: "none" });
      }
    } finally {
      wx.hideLoading();
    }
  },

  chooseSettlementVoucher() {
    const remaining = 3 - this.data.settlementVouchers.length;
    if (remaining <= 0) {
      wx.showToast({ title: "最多上传 3 张凭证", icon: "none" });
      return;
    }
    wx.chooseMedia({
      count: remaining,
      mediaType: ["image"],
      sizeType: ["compressed"],
      sourceType: ["album", "camera"],
      success: (res) => {
        const valid = [];
        let rejected = 0;
        (res.tempFiles || []).forEach((file) => {
          if (file.size && file.size > 5 * 1024 * 1024) {
            rejected += 1;
            return;
          }
          valid.push(file.tempFilePath);
        });

        if (rejected) {
          wx.showToast({
            title: `已过滤 ${rejected} 张超过 5M 的图片`,
            icon: "none"
          });
        }

        const vouchers = this.data.settlementVouchers.concat(valid).slice(0, 3);
        this.setData({ settlementVouchers: vouchers });
      }
    });
  },

  async previewSettlementVoucher(event) {
    const { index } = event.currentTarget.dataset;
    const vouchers = this.data.settlementVouchers;
    if (!vouchers || !vouchers.length) return;

    wx.showLoading({ title: "加载中..." });
    try {
      // 转换云存储 fileID 为临时访问链接
      const cloudIds = vouchers.filter((p) => p && p.startsWith("cloud://"));
      const tempUrls = {};

      if (cloudIds.length > 0) {
        const res = await wx.cloud.getTempFileURL({ fileList: cloudIds });
        (res.fileList || []).forEach((item) => {
          if (item.status === 0 && item.tempFileURL) {
            tempUrls[item.fileID] = item.tempFileURL;
          }
        });
      }

      // 构建最终的预览 URL 数组
      const previewUrls = vouchers.map((p) => {
        if (!p) return "";
        if (p.startsWith("cloud://")) {
          return tempUrls[p] || p;
        }
        return p;
      }).filter(Boolean);

      const currentUrl = previewUrls[index] || previewUrls[0];
      wx.hideLoading();

      if (previewUrls.length > 0) {
        wx.previewImage({
          current: currentUrl,
          urls: previewUrls
        });
      }
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: "图片加载失败", icon: "none" });
    }
  },

  chooseHistoricalSettlementVoucher() {
    const record = this.data.settledDetail;
    if (!record || !record._id) {
      wx.showToast({ title: "未找到结算记录", icon: "none" });
      return;
    }
    const existingCloudVouchers = Array.isArray(record.vouchers) ? record.vouchers.filter(Boolean) : [];
    const remaining = Math.max(0, 3 - existingCloudVouchers.length);
    if (!remaining) {
      wx.showToast({ title: "最多上传 3 张凭证", icon: "none" });
      return;
    }
    wx.chooseMedia({
      count: remaining,
      mediaType: ["image"],
      sizeType: ["compressed"],
      sourceType: ["album", "camera"],
      success: async (res) => {
        const localPaths = (res.tempFiles || [])
          .filter((file) => !file.size || file.size <= 5 * 1024 * 1024)
          .map((file) => file.tempFilePath)
          .filter(Boolean);
        if (!localPaths.length) {
          wx.showToast({ title: "请选择不超过 5M 的图片", icon: "none" });
          return;
        }
        wx.showLoading({ title: "上传凭证中", mask: true });
        try {
          const cloudPaths = await ensureCloudImages(localPaths, "settlement-vouchers");
          const vouchers = existingCloudVouchers.concat(cloudPaths).slice(0, 3);
          await dataAccessService.updateDocById(SETTLEMENT_RECORDS_COLLECTION, record._id, {
            vouchers,
            updatedAt: new Date()
          });
          const settledDetail = { ...record, vouchers };
          const settledRecords = (this.data.settledRecords || []).map((item) => (
            item._id === record._id ? settledDetail : item
          ));
          this.setData({
            settledDetail,
            settledRecords,
            settlementVouchers: this.data.settlementVouchers.concat(localPaths).slice(0, 3)
          });
          await addOperationLog({
            title: "补传结算凭证",
            target: record.settlementNo || record._id,
            type: "结算",
            note: `新增 ${cloudPaths.length} 张凭证`
          });
          wx.showToast({ title: "凭证已保存", icon: "success" });
        } catch (error) {
          console.error("chooseHistoricalSettlementVoucher failed:", error);
          wx.showToast({ title: "凭证上传失败", icon: "none" });
        } finally {
          wx.hideLoading();
        }
      }
    });
  },

  deleteSettlementVoucher(event) {
    const { index } = event.currentTarget.dataset;
    const vouchers = this.data.settlementVouchers.filter((_, i) => i !== index);
    this.setData({ settlementVouchers: vouchers });
  },

  async submitSettlement() {
    const user = this.data.currentUser;
    const items = this.data.settlementItems || [];
    if (!user || !items.length) return;
    if (this.data.submitting) {
      return;
    }
    const actualIncome = Number(this.data.settlementActualIncome);
    if (!Number.isFinite(actualIncome) || actualIncome < 0) {
      wx.showToast({ title: "请输入正确的实际销售额", icon: "none" });
      return;
    }
    if (!Array.isArray(this.data.settlementVouchers) || this.data.settlementVouchers.length === 0) {
      wx.showToast({ title: "请上传结算凭证", icon: "none" });
      return;
    }
    try {
      this.setData({ submitting: true });
      this.clearPageError();
      
      // 上传凭证图片
      let voucherCloudPaths = [];
      if (this.data.settlementVouchers.length > 0) {
        wx.showLoading({ title: "上传凭证中..." });
        voucherCloudPaths = await ensureCloudImages(
          this.data.settlementVouchers,
          "settlement-vouchers"
        );
        wx.hideLoading();
      }

      const now = new Date();
      const record = {
        settlementNo: this.data.settlementDraftNo || buildDraftSettlementNo(user, now),
        userId: user.id,
        userNickname: user.nickname,
        userAccount: user.account,
        date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`,
        month: `${now.getFullYear()} · ${String(now.getMonth() + 1).padStart(2, "0")}`,
        items: items.reduce((s, i) => s + Number(i.soldQty || 0), 0),
        gross: Number(this.data.settlementGross),
        commission: Number(this.data.settlementCommission),
        payable: Number(this.data.settlementPayable),
        actualIncome,
        settlementItems: items.map((item) => ({
          ...item,
          saleAmount: Number(item.saleAmount != null ? item.saleAmount : item.price * item.soldQty),
          rateFraction: normalizeRateFraction(item.rateFraction),
          rate: Number(item.rate || 0)
        })),
        vouchers: voucherCloudPaths,
        transferTime: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`,
        transferNote: `谷物手账结算款-${user.nickname}`,
        createdAt: now,
        updatedAt: now
      };
      await dataAccessService.addDoc(SETTLEMENT_RECORDS_COLLECTION, record);
      await Promise.all(
        items.map(async (item) => {
          const updated = await productsRepository.applySettlementToProduct(
            item.productId || item.id,
            Number(item.soldQty || 0),
            normalizeRateFraction(item.rateFraction)
          );
          if (!updated) {
            throw new Error(`商品结算状态更新失败: ${item.title || item.productId || item.id}`);
          }
        })
      );
      await addOperationLog({
        title: "提交结算",
        target: user.account || user.id,
        type: "结算",
        note: `${record.items} 件商品，应结算 ¥${record.payable.toFixed(2)}`
      });
      await this.refreshUserStats();
      this.setData({
        settlementItems: [],
        settlementDraftNo: "",
        settlementDraftCreatedAt: "",
        settlementGross: "0.00",
        settlementCommission: "0.00",
        settlementPayable: "0.00",
        settlementActualIncome: "",
        settlementSpreadText: "+ ¥0.00",
        settlementSpreadClass: "money-text-positive",
        currentView: "settlementUsers",
        currentUser: null,
        ...this.getViewCopy("settlementUsers")
      });
      await this.loadPendingSettlementUsers();
      wx.showToast({ title: "提交成功", icon: "success" });
    } catch (e) {
      await addOperationLog({
        title: "提交结算",
        target: user ? (user.account || user.id) : "未知用户",
        type: "结算",
        note: formatFailureContext(e, `${items.length} 条结算项`),
        success: false
      });
      this.handlePageError(e, "提交失败，请重试");
      console.error("submitSettlement error:", e);
    } finally {
      if (this.data._pageAlive) {
        this.setData({ submitting: false });
      }
    }
  },

  async loadSettledRecordsForCurrentUser() {
    const user = this.data.currentUser;
    if (!user) return;
    try {
      this.clearPageError();
      const settledRecords = await this.fetchSettlementRecordsForUser(user);
      this.applySettledRecordsToView(settledRecords);

      this.reconcileSettlementRecordsForCurrentUser()
        .then(async (result) => {
          if (!this.data._pageAlive || this.data.currentView !== "settledList") {
            return;
          }
          if (result && (result.removedDuplicateCount > 0 || result.repairedCount > 0)) {
            const latestRecords = await this.fetchSettlementRecordsForUser(user);
            if (!this.data._pageAlive || this.data.currentView !== "settledList") {
              return;
            }
            this.applySettledRecordsToView(latestRecords);
          }
        })
        .catch((error) => {
          console.warn("reconcileSettlementRecordsForCurrentUser:", error);
        });
    } catch (e) {
      this.setData({ settledRecords: [] });
      this.recalcSettledSummary();
      this.handlePageError(e, "已结算记录加载失败");
      console.warn("loadSettledRecordsForCurrentUser:", e);
    }
  },

  applySettledRecordsToView(settledRecords) {
    const uniqueRecordsMap = new Map();
    (Array.isArray(settledRecords) ? settledRecords : []).forEach((record) => {
      if (record && record._id) {
        uniqueRecordsMap.set(record._id, record);
      }
    });
    const uniqueSettledRecords = Array.from(uniqueRecordsMap.values());
    uniqueSettledRecords.sort((a, b) => new Date(b.date) - new Date(a.date));
    this.setData({ settledRecords: uniqueSettledRecords });
    this.recalcSettledSummary();
  },

  async reconcileSettlementRecordsForCurrentUser() {
    const user = this.data.currentUser;
    if (!user || !user.id) return;

    const userId = String(user.id);
    this._settlementReconcileDone = this._settlementReconcileDone || {};
    this._settlementReconcilePending = this._settlementReconcilePending || {};

    if (this._settlementReconcileDone[userId]) {
      return { removedDuplicateCount: 0, repairedCount: 0 };
    }
    if (this._settlementReconcilePending[userId]) {
      return this._settlementReconcilePending[userId];
    }

    this._settlementReconcilePending[userId] = (async () => {
      const settledRecords = await this.fetchSettlementRecordsForUser(user);
      const { records: dedupedRecords, removedCount: removedDuplicateCount } = await this.removeDuplicateSettlementRecordsForUser(user, settledRecords);
      let repairedCount = 0;

      for (const record of dedupedRecords) {
        const settlementItems = Array.isArray(record && record.settlementItems) ? record.settlementItems : [];
        for (const item of settlementItems) {
          const batchIndex = Number(item && item.batchIndex);
          const quantity = Number(item && item.soldQty || 0);
          const productId = String((item && (item.productId || item.id)) || "").trim();

          if (!productId || !Number.isInteger(batchIndex) || batchIndex < 0 || quantity <= 0) {
            continue;
          }

          const result = await productsRepository.repairSettlementToProduct(
            productId,
            quantity,
            batchIndex,
            normalizeRateFraction(item.rateFraction)
          );

          if (result && result.updated) {
            repairedCount += 1;
          }
        }
      }

      if (repairedCount > 0) {
        await addOperationLog({
          title: "修复历史结算状态",
          target: user.account || user.id,
          type: "结算",
          note: `自动补齐 ${repairedCount} 条历史结算商品状态`
        });
        await this.refreshUserStats();
      }

      this._settlementReconcileDone[userId] = true;
      return {
        removedDuplicateCount,
        repairedCount
      };
    })();

    try {
      await this._settlementReconcilePending[userId];
    } finally {
      delete this._settlementReconcilePending[userId];
    }
  },

  async removeDuplicateSettlementRecordsForUser(user, settledRecords) {
    const records = Array.isArray(settledRecords) ? [...settledRecords] : [];
    return {
      records,
      removedCount: 0
    };
  },

  async retryCurrentView() {
    const view = this.data.currentView;
    if (view === "userList" || view === "emptyUser") {
      await this.loadUsersFromDb();
      return;
    }
    if (view === "settlementUsers") {
      await this.loadPendingSettlementUsers();
      return;
    }
    if (view === "userGoods") {
      await this.loadUserGoodsForCurrentUser();
      return;
    }
    if (view === "soldGoods") {
      await this.loadSoldItemsForCurrentUser();
      return;
    }
    if (view === "settledList") {
      await this.loadSettledRecordsForCurrentUser();
      return;
    }
    if (["salesAnalysis", "pendingAnalysis", "pendingItemDetail", "settlementDates"].includes(view)) {
      await this.loadSalesAnalysis();
      return;
    }
    if (view === "settlement" || view === "settledDetail" || view === "userDetail") {
      await this.loadUsersFromDb();
    }
  },

  async openSettledDetail(event) {
    const recordId = event.currentTarget.dataset.id;
    const settledDetail = this.data.settledRecords.find((item) => item._id === recordId || item.id === recordId) || null;
    const settlementItems = ((settledDetail && settledDetail.settlementItems) || []).map((item, index) => ({
      ...item,
      rowKey: item.rowKey || `${item.id || "item"}-${index}`,
      totalPrice: item.totalPrice || (item.price * item.soldQty),
      payableAmount: Number(item.payableAmount != null ? item.payableAmount : calcPayableAmount(item.price, item.soldQty, item.rateFraction)),
      payableText: fmt2(item.payableAmount != null ? item.payableAmount : calcPayableAmount(item.price, item.soldQty, item.rateFraction))
    }));
    const subtitle = settledDetail ? `${settledDetail.date} · 共 ${settledDetail.items} 件商品` : "";
    
    // 先设置基础数据
    this.setData({
      settledDetail,
      settlementItems,
      settlementVouchers: [],
      settledDetailPayable: settledDetail ? fmt2(settledDetail.payable) : "0.00",
      settledDetailGross: settledDetail ? fmt2(settledDetail.gross) : "0.00",
      settledDetailCommission: settledDetail ? fmt2(settledDetail.commission) : "0.00",
      settledDetailActualIncome: settledDetail ? fmt2(settledDetail.actualIncome) : "0.00",
      settledDetailPlatform: settledDetail ? fmt2(Math.max(0, Number(settledDetail.actualIncome || 0) - Number(settledDetail.payable || 0))) : "0.00",
      currentView: "settledDetail",
      viewTitle: "结算详情",
      viewSubtitle: subtitle
    });

    // 转换云存储文件 ID 为临时访问链接
    const vouchers = (settledDetail && settledDetail.vouchers) || [];
    if (vouchers.length > 0) {
      try {
        const cloudIds = vouchers.filter((p) => p && p.startsWith("cloud://"));
        const tempUrls = {};

        if (cloudIds.length > 0) {
          const res = await wx.cloud.getTempFileURL({ fileList: cloudIds });
          (res.fileList || []).forEach((item) => {
            if (item.status === 0 && item.tempFileURL) {
              tempUrls[item.fileID] = item.tempFileURL;
            }
          });
        }

        const displayVouchers = vouchers.map((p) => {
          if (!p) return "";
          if (p.startsWith("cloud://")) {
            return tempUrls[p] || p;
          }
          return p;
        }).filter(Boolean);

        this.setData({ settlementVouchers: displayVouchers });
      } catch (e) {
        // 转换失败时使用原始路径
        this.setData({ settlementVouchers: vouchers });
      }
    }
  },

  recalcSettledSummary() {
    const settledRecords = this.data.settledRecords || [];
    const settledTotalPayable = settledRecords.reduce((sum, item) => sum + Number(item.payable || 0), 0).toFixed(2);
    const settledTotalItems = settledRecords.reduce((sum, item) => sum + Number(item.items || 0), 0);
    this.setData({ settledTotalPayable, settledTotalItems, settledTotalTimes: settledRecords.length });
  },

  preventBubble() {},

  recalcSoldSummary() {
    const selectedItems = this.data.soldItems.filter((item) => item.selected);
    const soldTotalGross = selectedItems.reduce((sum, item) => sum + item.price * item.soldQty, 0);
    const soldTotalActualIncome = selectedItems.reduce((sum, item) => (
      sum + Number(item.saleAmount != null ? item.saleAmount : item.price * item.soldQty)
    ), 0);
    const soldTotalSpread = soldTotalActualIncome - soldTotalGross;
    const soldTotalCommission = selectedItems.reduce((sum, item) => sum + item.price * item.soldQty * item.rateFraction, 0);
    const soldTotalPayable = selectedItems
      .reduce((sum, item) => sum + item.price * item.soldQty * (1 - item.rateFraction), 0)
      .toFixed(2);
    const selectedSoldCount = selectedItems.reduce((sum, item) => sum + Number(item.soldQty || 0), 0);
    this.setData({
      selectedSoldCount,
      soldTotalPayable,
      soldTotalGross: fmt2(soldTotalGross),
      soldTotalActualIncome: fmt2(soldTotalActualIncome),
      soldTotalSpreadText: `${soldTotalSpread < 0 ? "−" : "+"} ¥${fmt2(Math.abs(soldTotalSpread))}`,
      soldTotalSpreadClass: soldTotalSpread < 0 ? "money-text-negative" : "money-text-positive",
      soldTotalCommission: fmt2(soldTotalCommission)
    });
  },

  applyRoleFilter() {
    const { users, selectedRoleIndex, selectedInactiveIndex, userListKeyword } = this.data;
    let filteredUsers = users;
    if (selectedRoleIndex === 1) filteredUsers = users.filter((u) => u.canConsign);
    if (selectedRoleIndex === 2) filteredUsers = users.filter((u) => !u.canConsign);
    if (selectedInactiveIndex > 0) {
      const minDays = Number(String(this.data.inactiveOptions[selectedInactiveIndex] || "").replace(/\D/g, "")) || 0;
      filteredUsers = filteredUsers.filter((u) => Number(u.inactiveDays || 0) >= minDays);
    }
    const q = userListKeyword.trim();
    if (q) {
      filteredUsers = filteredUsers.filter((u) =>
        [u.name, u.account, u.publicId].some((value) => String(value || "").toLowerCase().includes(q.toLowerCase()))
      );
    }
    filteredUsers = filteredUsers.map((u) => ({
      ...u,
      selectable: canDeleteUser(u),
      selected: this.data.selectedUserIds.includes(u.id)
    }));
    const selectableIds = filteredUsers.filter((item) => item.selectable).map((item) => item.id);
    const allSelectableChecked = Boolean(
      selectableIds.length && selectableIds.every((id) => this.data.selectedUserIds.includes(id))
    );
    this.setData({ filteredUsers, allSelectableChecked });
  },

  // 用户商品筛选下拉
  toggleDropdown(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({
      activeDropdown: this.data.activeDropdown === key ? null : key
    });
  },

  closeDropdown() {
    this.setData({ activeDropdown: null });
  },

  onUserGoodsDropdownSelect(e) {
    const { key, index } = e.currentTarget.dataset;
    const indexKeyMap = {
      status: "userGoodsStatusIndex",
      role: "userGoodsRoleIndex",
      type: "userGoodsTypeIndex",
      ip: "userGoodsIpIndex"
    };
    if (!indexKeyMap[key]) return;
    this.setData({ [indexKeyMap[key]]: Number(index), activeDropdown: null });
    this.applyUserGoodsFilter();
  },

  switchUserGoodsTab(e) {
    this.setData({ userGoodsTab: e.currentTarget.dataset.tab || "all" });
    this.applyUserGoodsFilter();
  },

  toggleUserGoodsBatch() {
    this.setData({
      userGoodsBatchMode: !this.data.userGoodsBatchMode,
      selectedGoodsIds: []
    });
    this.applyUserGoodsFilter();
  },

  toggleGoodsSelection(e) {
    const id = String(e.currentTarget.dataset.id || "");
    if (!id) return;
    const selected = new Set(this.data.selectedGoodsIds || []);
    selected.has(id) ? selected.delete(id) : selected.add(id);
    this.setData({ selectedGoodsIds: Array.from(selected) });
    this.applyUserGoodsFilter();
  },

  async handleUserGoodsBatchDown() {
    const selected = (this.data.userGoodsItems || []).filter((item) => this.data.selectedGoodsIds.includes(String(item.id)));
    if (!selected.length) return wx.showToast({ title: "请先选择商品", icon: "none" });
    if (selected.some((item) => !item.canDown)) return wx.showToast({ title: "只能下架有可售库存的已上架商品", icon: "none" });
    wx.showModal({
      title: "确认下架",
      content: `确认下架已选择的 ${selected.length} 项商品吗？`,
      success: async ({ confirm }) => {
        if (!confirm) return;
        try {
          await productsRepository.bulkUpdateStatus(selected.map((item) => item.id), "down");
          await addOperationLog({ title: "批量下架寄售商品", target: `${selected.length} 项商品`, type: "商品" });
          wx.showToast({ title: "下架成功", icon: "success" });
          this.setData({ selectedGoodsIds: [], userGoodsBatchMode: false });
          await this.loadUserGoodsForCurrentUser();
        } catch (error) {
          this.handlePageError(error, "下架失败，请重试");
        }
      }
    });
  },

  async handleUserGoodsBatchDelete() {
    const selected = (this.data.userGoodsItems || []).filter((item) => this.data.selectedGoodsIds.includes(String(item.id)));
    if (!selected.length) return wx.showToast({ title: "请先选择商品", icon: "none" });
    if (selected.some((item) => item.hasSaleHistory)) return wx.showToast({ title: "已出售或已结算商品不可删除", icon: "none" });
    wx.showModal({
      title: "确认删除",
      content: `删除后无法恢复，确认删除已选择的 ${selected.length} 项商品吗？`,
      confirmColor: "#ef3340",
      success: async ({ confirm }) => {
        if (!confirm) return;
        try {
          await productsRepository.deleteProducts(selected.map((item) => item.id));
          await addOperationLog({ title: "批量删除寄售商品", target: `${selected.length} 项商品`, type: "商品" });
          wx.showToast({ title: "删除成功", icon: "success" });
          this.setData({ selectedGoodsIds: [], userGoodsBatchMode: false });
          await this.loadUserGoodsForCurrentUser();
        } catch (error) {
          this.handlePageError(error, "删除失败，请重试");
        }
      }
    });
  },

  applyUserGoodsFilter() {
    const {
      userGoodsItems, userGoodsStatusIndex, userGoodsKeyword, userGoodsTab,
      userGoodsRoleOptions, userGoodsRoleIndex, userGoodsTypeOptions, userGoodsTypeIndex,
      userGoodsIpOptions, userGoodsIpIndex, selectedGoodsIds
    } = this.data;
    let filteredUserGoodsItems = userGoodsItems;
    
    if (userGoodsStatusIndex === 1) {
      filteredUserGoodsItems = userGoodsItems.filter((item) => item.statusKeys.includes("up"));
    } else if (userGoodsStatusIndex === 2) {
      filteredUserGoodsItems = userGoodsItems.filter((item) => item.statusKeys.includes("down"));
    } else if (userGoodsStatusIndex === 3) {
      filteredUserGoodsItems = userGoodsItems.filter((item) => item.statusKeys.includes("sold"));
    } else if (userGoodsStatusIndex === 4) {
      filteredUserGoodsItems = userGoodsItems.filter((item) => item.statusKeys.includes("settled"));
    }

    if (userGoodsTab && userGoodsTab !== "all") {
      filteredUserGoodsItems = filteredUserGoodsItems.filter((item) => item.statusKeys.includes(userGoodsTab));
    }
    if (userGoodsRoleIndex > 0) filteredUserGoodsItems = filteredUserGoodsItems.filter((item) => item.role === userGoodsRoleOptions[userGoodsRoleIndex]);
    if (userGoodsTypeIndex > 0) filteredUserGoodsItems = filteredUserGoodsItems.filter((item) => item.type === userGoodsTypeOptions[userGoodsTypeIndex]);
    if (userGoodsIpIndex > 0) filteredUserGoodsItems = filteredUserGoodsItems.filter((item) => item.ip === userGoodsIpOptions[userGoodsIpIndex]);

    const q = String(userGoodsKeyword || "").trim().toLowerCase();
    if (q) {
      filteredUserGoodsItems = filteredUserGoodsItems.filter((item) =>
        [item.title, item.ip, item.type, item.series, item.owner]
          .map((value) => String(value || "").toLowerCase())
          .some((value) => value.includes(q))
      );
    }
    
    filteredUserGoodsItems = filteredUserGoodsItems.map((item) => ({
      ...item,
      selected: (selectedGoodsIds || []).includes(String(item.id))
    }));
    this.setData({ filteredUserGoodsItems });
  },

  getViewCopy(viewId) {
    const copyMap = {
      userList: { viewTitle: "用户管理", viewSubtitle: "" },
      userDetail: { viewTitle: "用户详情", viewSubtitle: "" },
      userDetailSaved: { viewTitle: "用户详情", viewSubtitle: "" },
      userGoods: { viewTitle: "寄售商品管理", viewSubtitle: `${this.data.currentUser ? this.data.currentUser.goodsCount : 0} 件` },
      userGoodsFilters: { viewTitle: "全部寄售商品", viewSubtitle: "商品筛选下拉状态" },
      salesAnalysis: { viewTitle: "销售数据分析", viewSubtitle: "" },
      pendingAnalysis: { viewTitle: "待结算详情", viewSubtitle: "" },
      pendingItemDetail: { viewTitle: "明细详情", viewSubtitle: "" },
      settlementDates: { viewTitle: "选择结算日期", viewSubtitle: "" },
      soldGoods: { viewTitle: "已售出 · 待结算", viewSubtitle: "" },
      settlementUsers: { viewTitle: "待结算", viewSubtitle: "" },
      settlement: { viewTitle: "结算", viewSubtitle: "确认信息后提交" },
      settledList: { viewTitle: "已结算记录", viewSubtitle: "历史结算" },
      settledDetail: { viewTitle: "结算详情", viewSubtitle: "" },
      confirmDialog: { viewTitle: "确认操作", viewSubtitle: "" },
      emptyUser: { viewTitle: "用户管理", viewSubtitle: "搜索结果为空状态" }
    };
    return copyMap[viewId] || copyMap.userList;
  },

  goStats() {
    navigateAdminRoot("/admin/pages/stats/stats");
  },
  goGoods() {
    navigateAdminRoot("/admin/pages/goods/list/list");
  },
  goPromotion() {
    navigateAdminRoot("/promotion/pages/center/center");
  },
  goUsers() {
    // 待结算流程复用了用户页路由。同一路由下不能依赖 redirectTo，
    // 否则导航工具会判定为当前页并保留 settlementUsers 等子视图。
    if (this.data.currentView !== "userList") {
      this.setData({
        currentView: "userList",
        currentUser: null,
        settlementEntryFromStats: false,
        pendingUserKeyword: "",
        pageError: "",
        ...this.getViewCopy("userList")
      });
      this.applyRoleFilter();
      return;
    }
    navigateAdminRoot("/admin/pages/users/users");
  },
  goSettings() {
    navigateAdminRoot("/admin/pages/settings/settings");
  }
});
