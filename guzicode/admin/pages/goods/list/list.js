const productsRepository = require("../../../../utils/productsRepository");
const usersRepository = require("../../../../utils/usersRepository");
const { buildProductCard, getStatusMeta } = require("../../../../utils/productPresentation");
const { reconcileDatabaseInventory } = require("../../../../utils/settlementPresentation");
const dataAccessService = require("../../../../utils/dataAccessService");
const { navigateAdminRoot } = require("../../../../utils/adminNavigation");
const { addOperationLog, formatFailureContext } = require("../../../../utils/adminSettings");
const session = require("../../../../utils/session");
const { debounce } = require("../../../../utils/debounce");

const STATUS_OPTIONS = [
  { label: "全部状态", value: "all" },
  { label: "已上架", value: "up" },
  { label: "已下架", value: "down" },
  { label: "已售出", value: "sold" },
  { label: "已结算", value: "settled" }
];

const LIST_PAGE_SIZE = 30;
const SETTLEMENT_RECORDS_COLLECTION = "settlement_records";

function persistBase64Image(source, cacheKey) {
  const matched = String(source || "").match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!matched) return Promise.resolve(source || "");
  const extensionMap = { jpeg: "jpg", "svg+xml": "svg" };
  const extension = extensionMap[matched[1]] || matched[1] || "png";
  const safeKey = String(cacheKey || Date.now()).replace(/[^A-Za-z0-9_-]/g, "_");
  const filePath = `${wx.env.USER_DATA_PATH}/product_cover_${safeKey}.${extension}`;
  const data = wx.base64ToArrayBuffer(matched[2]);
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().writeFile({
      filePath,
      data,
      success: () => resolve(filePath),
      fail: reject
    });
  });
}

function resolveOwnerName(product, consignmentUsers) {
  const ownerUserId = String(product && product.ownerUserId || "").trim();
  const owner = String(product && product.owner || "").trim();
  const list = Array.isArray(consignmentUsers) ? consignmentUsers : [];

  if (ownerUserId) {
    const matchedById = list.find((item) => String(item && item._id || "").trim() === ownerUserId);
    const nicknameById = String(matchedById && matchedById.nickname || "").trim();
    if (nicknameById) {
      return nicknameById;
    }
  }

  if (owner) {
    const matchedByAccount = list.find((item) => String(item && item.account || "").trim() === owner);
    const nicknameByAccount = String(matchedByAccount && matchedByAccount.nickname || "").trim();
    if (nicknameByAccount) {
      return nicknameByAccount;
    }
  }

  return owner;
}

function sortProducts(products) {
  return products.sort((left, right) => {
    const statusOrder = {
      up: 0,
      sold: 1,
      down: 2,
      settled: 3
    };
    const leftStatusOrder = statusOrder[left.displayStatus] == null ? 4 : statusOrder[left.displayStatus];
    const rightStatusOrder = statusOrder[right.displayStatus] == null ? 4 : statusOrder[right.displayStatus];
    if (leftStatusOrder !== rightStatusOrder) {
      return leftStatusOrder - rightStatusOrder;
    }
    const leftTime = new Date(left.createdAt || left.updatedAt || 0).getTime();
    const rightTime = new Date(right.createdAt || right.updatedAt || 0).getTime();
    if (leftTime !== rightTime) return rightTime - leftTime;
    return String(right.id || "").localeCompare(String(left.id || ""), "zh-Hans-CN");
  });
}

function sortOptionValues(values) {
  return Array.from(new Set((Array.isArray(values) ? values : []).filter(Boolean)))
    .sort((left, right) => String(left).localeCompare(String(right), "zh-Hans-CN"));
}

function buildDisplayProducts(productItems, consignmentUsers, settlementRecords = []) {
  return sortProducts(productItems.map((item) => {
    const displayOwner = resolveOwnerName(item, consignmentUsers);
    const inventory = reconcileDatabaseInventory(item, settlementRecords);
    const card = buildProductCard({
      ...item,
      owner: displayOwner,
      ownerRaw: item.owner || "",
      soldCount: inventory.soldCount,
      settledCount: inventory.settledCount
    });
    // “已售出”是待结算入口：只要该商品仍有待结算售出数量，就应出现在此处。
    // 不能等到商品全部卖完才显示，否则部分售出的商品会遗漏。
    const displayStatus = inventory.soldCount > 0 ? "sold" : card.displayStatus;
    const statusMeta = getStatusMeta(displayStatus);
    const rawCoverImage = String(card.coverImage || "");
    const coverImage = rawCoverImage.indexOf("data:image/") === 0 && rawCoverImage.length > 120 * 1024
      ? ""
      : rawCoverImage;

    // 列表只保留卡片渲染和批量选择需要的轻量字段。
    // 禁止把 images / soldBatches / links / logs 等大字段复制进 setData。
    return {
      id: card.id,
      docId: card._id || "",
      title: card.title,
      role: card.role || "",
      series: card.series || "",
      ip: card.ip || "",
      owner: displayOwner,
      ownerRaw: item.owner || "",
      typeLabel: card.typeLabel,
      quality: card.quality || "clean",
      qualityLabel: card.qualityLabel,
      priceText: card.priceText,
      displayStatus,
      statusLabel: statusMeta.label,
      statusClassName: statusMeta.className,
      remainingCount: card.remainingCount,
      coverImage,
      createdAt: card.createdAt || "",
      updatedAt: card.updatedAt || ""
    };
  }));
}

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    contentPaddingTop: 64,
    filteredProducts: [],
    filteredTotalCount: 0,
    hasMoreProducts: false,
    loading: true,
    hasLoaded: false,
    loadError: "",
    ownerOptions: ["全部用户"],
    ownerIndex: 0,
    statusIndex: 0,
    statusLabels: ["商品状态", "已上架", "已下架", "已售出", "已结算"],
    roleOptions: ["全部角色"],
    roleIndex: 0,
    typeOptions: ["全部类型"],
    typeIndex: 0,
    searchText: "",
    inputText: "",
    activeDropdown: "",
    multiSelect: false,
    selectedIds: [],
    allSelectableChecked: false,
    deleteModalVisible: false,
    deletingProducts: false,
    settlementReconciling: false,
    settlementLoadError: ""
  },

  onLoad(options = {}) {
    this._allProducts = [];
    this._filteredProducts = [];
    this._coverCache = new Map();
    this._coverLoading = new Set();
    this._filterSignature = "";
    this._visibleCount = LIST_PAGE_SIZE;
    this._refreshOnShow = false;
    this._productLoadToken = 0;
    this.handleCardTap = debounce(this.handleCardTap.bind(this), 500);
    this.handleBatchDelete = debounce(this.handleBatchDelete.bind(this), 800);
    this.handleBatchUp = debounce(this.handleBatchUp.bind(this), 800);
    this.handleBatchDown = debounce(this.handleBatchDown.bind(this), 800);
    this.handleOpenCreate = debounce(this.handleOpenCreate.bind(this), 500);
    this.goStats = debounce(this.goStats.bind(this), 500);
    this.goGoods = debounce(this.goGoods.bind(this), 500);
    this.goPromotion = debounce(this.goPromotion.bind(this), 500);
    this.goUsers = debounce(this.goUsers.bind(this), 500);
    this.goSettings = debounce(this.goSettings.bind(this), 500);
    
    const currentSession = session.getSession();
    if (!currentSession || currentSession.role !== "admin") {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }
    const status = String(options.status || "all");
    const idx = STATUS_OPTIONS.findIndex((item) => item.value === status);
    if (idx >= 0) {
      this.setData({ statusIndex: idx });
    }
    const sysInfo = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const menuBtn = wx.getMenuButtonBoundingClientRect();
    const statusBarHeight = sysInfo.statusBarHeight || 20;
    const capGap = menuBtn ? (menuBtn.top - statusBarHeight) * 2 : 8;
    const navBarHeight = menuBtn ? menuBtn.height + capGap : 44;
    const contentPaddingTop = statusBarHeight + navBarHeight;
    this.setData({ statusBarHeight, navBarHeight, contentPaddingTop });
  },

  async onShow() {
    const currentSession = session.getSession();
    if (!currentSession || currentSession.role !== "admin") {
      wx.reLaunch({ url: "/auth/pages/entry/entry" });
      return;
    }
    // Returning from the background should keep the current list and scroll
    // position. Pages that can change products request a refresh explicitly.
    if (this.data.hasLoaded && !this._refreshOnShow) return;
    this._refreshOnShow = false;
    await this.loadProducts();
  },

  async loadProducts() {
    const loadToken = ++this._productLoadToken;
    this.setData({
      loading: true,
      loadError: "",
      multiSelect: false,
      selectedIds: [],
      settlementReconciling: true,
      settlementLoadError: ""
    });
    try {
      const productItems = await productsRepository.getProductListProducts();
      if (loadToken !== this._productLoadToken) return;
      this._lastProductItems = productItems;
      this._lastConsignmentUsers = [];
      this._lastSettlementRecords = [];
      this.renderProductItems(productItems, [], []);
      if (!productItems.length) {
        this.setData({ settlementReconciling: false });
        return;
      }
      await this.loadProductSupportData(loadToken, productItems);
    } catch (error) {
      const loadError = String(
        (error && (error.userMessage || error.message || error.errMsg))
        || "商品数据加载失败"
      );
      this.setData({ loading: false, hasLoaded: true, loadError, settlementReconciling: false });
      wx.showToast({ title: loadError, icon: "none" });
    }
  },

  async loadProductSupportData(loadToken, productItems) {
    const [usersResult, settlementsResult] = await Promise.allSettled([
      usersRepository.listConsignmentUsers(),
      dataAccessService.fetchAll(SETTLEMENT_RECORDS_COLLECTION, {
        fields: { _id: true, settlementItems: true }
      })
    ]);
    if (loadToken !== this._productLoadToken) return;

    const consignmentUsers = usersResult.status === "fulfilled" ? usersResult.value : [];
    if (usersResult.status === "rejected") {
      console.warn("consignment users load failed; displaying stored owner names", usersResult.reason);
    }
    this._lastConsignmentUsers = consignmentUsers;

    if (settlementsResult.status === "fulfilled") {
      this._lastSettlementRecords = settlementsResult.value;
      this.renderProductItems(productItems, consignmentUsers, settlementsResult.value);
      this.setData({ settlementReconciling: false, settlementLoadError: "" });
      return;
    }

    console.warn("settlement status reconciliation failed:", settlementsResult.reason);
    this.renderProductItems(productItems, consignmentUsers, []);
    this.setData({
      settlementReconciling: false,
      settlementLoadError: "结算状态核对失败，批量操作已暂停。点击此处重试。"
    });
  },

  renderProductItems(productItems, consignmentUsers, settlementRecords) {
      const rawProducts = buildDisplayProducts(productItems, consignmentUsers, settlementRecords);
      const selectedOwner = this.data.ownerOptions[this.data.ownerIndex] || "全部用户";
      const selectedRole = this.data.roleOptions[this.data.roleIndex] || "全部角色";
      const selectedType = this.data.typeOptions[this.data.typeIndex] || "全部类型";
      const ownerPool = [
        ...consignmentUsers.map((item) => String(item.nickname || "").trim()).filter(Boolean),
        ...rawProducts.map((item) => String(item.owner || "").trim()).filter(Boolean)
      ];
      const ownerOptions = ["全部用户"].concat(sortOptionValues(ownerPool));
      const ownerIndex = Math.max(0, ownerOptions.indexOf(selectedOwner));

      const rolePool = rawProducts.map((item) => String(item.role || "").trim()).filter(Boolean);
      const roleOptions = ["全部角色"].concat(sortOptionValues(rolePool));
      const roleIndex = Math.max(0, roleOptions.indexOf(selectedRole));

      const typePool = rawProducts.map((item) => String(item.typeLabel || "").trim()).filter(Boolean);
      const typeOptions = ["全部类型"].concat(sortOptionValues(typePool));
      const typeIndex = Math.max(0, typeOptions.indexOf(selectedType));

      const selectedIds = this.data.selectedIds.filter((id) => rawProducts.some((item) => item.id === id));

      this._allProducts = rawProducts;
      this.setData({
        ownerOptions,
        ownerIndex,
        roleOptions,
        roleIndex,
        typeOptions,
        typeIndex,
        selectedIds,
        loading: false,
        hasLoaded: true
      }, () => {
        // setData 完成后再读取筛选项。否则首次进入页面时 applyFilters
        // 可能读取到旧的“角色 / IP”占位值，把全部商品错误过滤掉。
        this.applyFilters();
      });
  },

  async loadSettlementRecords(loadToken, productItems, consignmentUsers) {
    try {
      const settlementRecords = await dataAccessService.fetchAll(SETTLEMENT_RECORDS_COLLECTION, {
        fields: { _id: true, settlementItems: true }
      });
      if (loadToken !== this._productLoadToken) return;
      this._lastSettlementRecords = settlementRecords;
      this.renderProductItems(productItems, consignmentUsers, settlementRecords);
      this.setData({ settlementReconciling: false, settlementLoadError: "" });
    } catch (error) {
      if (loadToken !== this._productLoadToken) return;
      console.warn("settlement status reconciliation failed:", error);
      this.setData({
        settlementReconciling: false,
        settlementLoadError: "结算状态核对失败，批量操作已暂停。点击此处重试。"
      });
    }
  },

  retrySettlementRecords() {
    if (this.data.settlementReconciling || !this._lastProductItems) return;
    const loadToken = ++this._productLoadToken;
    this.setData({ settlementReconciling: true, settlementLoadError: "" });
    this.loadSettlementRecords(loadToken, this._lastProductItems, this._lastConsignmentUsers || []);
  },

  retryLoadProducts() {
    this.loadProducts();
  },

  applyFilters() {
    const keyword = this.data.searchText.trim().toLowerCase();
    const hasKeyword = Boolean(keyword);
    const searchMatchedProducts = this.buildSearchMatchedProducts(this._allProducts || [], keyword);
    const ownerPool = searchMatchedProducts.map((item) => String(item.owner || "").trim()).filter(Boolean);
    const rolePool = searchMatchedProducts.map((item) => String(item.role || "").trim()).filter(Boolean);
    const typePool = searchMatchedProducts.map((item) => String(item.typeLabel || "").trim()).filter(Boolean);
    const statusValues = new Set(searchMatchedProducts.map((item) => item.displayStatus));
    const ownerOptions = ["全部用户"].concat(sortOptionValues(ownerPool));
    const roleOptions = ["全部角色"].concat(sortOptionValues(rolePool));
    const typeOptions = ["全部类型"].concat(sortOptionValues(typePool));
    const statusLabels = STATUS_OPTIONS
      .filter((item) => item.value === "all" || statusValues.has(item.value))
      .map((item) => item.label);
    const currentOwner = this.data.ownerOptions[this.data.ownerIndex];
    const currentStatusLabel = this.data.statusLabels[this.data.statusIndex];
    const currentRole = this.data.roleOptions[this.data.roleIndex];
    const currentType = this.data.typeOptions[this.data.typeIndex];
    const owner = ownerOptions.includes(currentOwner) ? currentOwner : "全部用户";
    const statusLabel = statusLabels.includes(currentStatusLabel) ? currentStatusLabel : statusLabels[0];
    const role = roleOptions.includes(currentRole) ? currentRole : "全部角色";
    const type = typeOptions.includes(currentType) ? currentType : "全部类型";
    const status = STATUS_OPTIONS.find((item) => item.label === statusLabel).value;

    this.setData({
      ownerOptions,
      ownerIndex: Math.max(0, ownerOptions.indexOf(owner)),
      statusLabels,
      statusIndex: Math.max(0, statusLabels.indexOf(statusLabel)),
      roleOptions,
      roleIndex: Math.max(0, roleOptions.indexOf(role)),
      typeOptions,
      typeIndex: Math.max(0, typeOptions.indexOf(type))
    });

    const filteredProducts = (this._allProducts || [])
      .filter((item) => {
        if (owner !== "全部用户" && item.owner !== owner) return false;
        if (status !== "all" && item.displayStatus !== status) return false;
        if (role !== "全部角色" && item.role !== role) return false;
        if (type !== "全部类型" && item.typeLabel !== type) return false;
        if (!hasKeyword) return true;
        return searchMatchedProducts.includes(item);
      })
      .map((item) => {
        // 批量管理支持选择所有状态，删除与状态流转规则在具体操作页校验。
        const selectable = true;
        return {
          ...item,
          // 切换筛选或批量模式时重新使用已落盘的封面路径，避免图片消失。
          coverImage: (this._coverCache && this._coverCache.get(item.docId)) || item.coverImage || "",
          selectable,
          selected: this.data.selectedIds.includes(item.id)
        };
      });

    const selectableIds = filteredProducts.filter((item) => item.selectable).map((item) => item.id);
    const allSelectableChecked = Boolean(
      selectableIds.length && selectableIds.every((id) => this.data.selectedIds.includes(id))
    );

    // Keep the same window of products when returning from details or changing
    // batch selections. A new search/filter intentionally starts at page one.
    const filterSignature = JSON.stringify([keyword, owner, status, role, type]);
    if (filterSignature !== this._filterSignature) {
      this._filterSignature = filterSignature;
      this._visibleCount = LIST_PAGE_SIZE;
    }
    this._filteredProducts = filteredProducts;
    this.renderFilteredProducts(this._visibleCount, allSelectableChecked);
  },

  renderFilteredProducts(visibleCount, allSelectableChecked = this.data.allSelectableChecked) {
    const allItems = this._filteredProducts || [];
    const nextCount = Math.min(Math.max(Number(visibleCount) || LIST_PAGE_SIZE, LIST_PAGE_SIZE), allItems.length);
    this._visibleCount = Math.max(LIST_PAGE_SIZE, nextCount);
    this.setData({
      filteredProducts: allItems.slice(0, nextCount),
      filteredTotalCount: allItems.length,
      hasMoreProducts: nextCount < allItems.length,
      allSelectableChecked
    }, () => this.loadVisibleCovers());
  },

  async loadVisibleCovers() {
    const pending = this.data.filteredProducts.filter((item) => (
      item.docId
      && !item.coverImage
      && !this._coverCache.has(item.docId)
      && !this._coverLoading.has(item.docId)
    ));
    if (!pending.length) return;

    pending.forEach((item) => this._coverLoading.add(item.docId));
    try {
      const covers = await productsRepository.getProductCoversByDocIds(pending.map((item) => item.docId));
      const updates = {};
      await Promise.all(pending.map(async (item) => {
        const source = covers.get(item.docId) || "";
        let coverImage = source;
        try {
          coverImage = source ? await persistBase64Image(source, item.docId) : "";
        } catch (error) {
          console.warn("商品封面缓存失败", item.docId, error);
        }
        this._coverCache.set(item.docId, coverImage);
        const allTarget = (this._filteredProducts || []).find((product) => product.docId === item.docId);
        const visibleIndex = this.data.filteredProducts.findIndex((product) => product.docId === item.docId);
        if (allTarget) allTarget.coverImage = coverImage;
        if (visibleIndex >= 0) updates[`filteredProducts[${visibleIndex}].coverImage`] = coverImage;
      }));
      if (Object.keys(updates).length) this.setData(updates);
    } catch (error) {
      console.warn("商品封面批量加载失败", error);
      pending.forEach((item) => this._coverCache.set(item.docId, ""));
    } finally {
      pending.forEach((item) => this._coverLoading.delete(item.docId));
    }
  },

  onReachBottom() {
    if (!this.data.hasMoreProducts) return;
    this.renderFilteredProducts(this._visibleCount + LIST_PAGE_SIZE);
  },

  onSearchInput(event) {
    this.setData({
      inputText: event.detail.value
    });
  },

  doSearch() {
    this.setData({
      searchText: this.data.inputText
    }, () => this.applyFilters());
  },

  clearSearch() {
    this.setData({
      inputText: "",
      searchText: ""
    }, () => this.applyFilters());
  },

  buildSearchMatchedProducts(products, keyword) {
    const normalizedKeyword = String(keyword || "").trim().toLowerCase();
    if (!normalizedKeyword) return products;
    return products.filter((item) => [
      item.title,
      item.role,
      item.series,
      item.ip,
      item.typeLabel,
      item.owner,
      item.ownerRaw,
      item.id
    ].join("|").toLowerCase().includes(normalizedKeyword));
  },

  toggleDropdown(event) {
    const key = event.currentTarget.dataset.key;
    this.setData({
      activeDropdown: this.data.activeDropdown === key ? "" : key
    });
  },

  closeDropdown() {
    this.setData({ activeDropdown: "" });
  },

  onDropdownSelect(event) {
    const { key, index } = event.currentTarget.dataset;
    const idx = Number(index);
    const nextData = { activeDropdown: "" };
    if (key === "owner") nextData.ownerIndex = idx;
    if (key === "status") nextData.statusIndex = idx;
    if (key === "role") nextData.roleIndex = idx;
    if (key === "type") nextData.typeIndex = idx;
    this.setData(nextData, () => this.applyFilters());
  },

  toggleMultiSelect() {
    if (this.data.multiSelect) {
      this.setData({
        multiSelect: false,
        selectedIds: [],
        allSelectableChecked: false
      }, () => this.applyFilters());
      return;
    }

    if (this.data.settlementReconciling || this.data.settlementLoadError) {
      wx.showToast({ title: "请先完成结算状态核对", icon: "none" });
      return;
    }

    this.setData({
      multiSelect: true
    }, () => this.applyFilters());
  },

  handleCardTap(event) {
    const { id } = event.currentTarget.dataset;

    if (this.data.multiSelect) {
      this.toggleSelectionById(id);
      return;
    }

    wx.navigateTo({
      url: `/admin/pages/goods/detail/detail?id=${id}`
    });
    this._refreshOnShow = true;
  },

  toggleSelectionById(id) {
    if (this.data.settlementReconciling || this.data.settlementLoadError) return;
    const target = (this._filteredProducts || []).find((item) => item.id === id);
    if (!target || !target.selectable) {
      wx.showToast({
        title: "已售出或已结算商品不支持批量操作",
        icon: "none"
      });
      return;
    }

    const selectedSet = new Set(this.data.selectedIds);
    if (selectedSet.has(id)) {
      selectedSet.delete(id);
    } else {
      selectedSet.add(id);
    }

    this.setData({
      selectedIds: Array.from(selectedSet)
    }, () => this.applyFilters());
  },

  toggleSelectAll() {
    if (this.data.settlementReconciling || this.data.settlementLoadError) return;
    const selectableIds = (this._filteredProducts || []).filter((item) => item.selectable).map((item) => item.id);
    if (!selectableIds.length) {
      wx.showToast({
        title: "当前列表没有可批量操作的商品",
        icon: "none"
      });
      return;
    }

    if (this.data.allSelectableChecked) {
      const remaining = this.data.selectedIds.filter((id) => !selectableIds.includes(id));
      this.setData({
        selectedIds: remaining
      }, () => this.applyFilters());
    } else {
      const merged = Array.from(new Set(this.data.selectedIds.concat(selectableIds)));
      this.setData({
        selectedIds: merged
      }, () => this.applyFilters());
    }
  },

  handleBatchDelete() {
    if (!this.data.selectedIds.length) {
      wx.showToast({
        title: "请先选择商品",
        icon: "none"
      });
      return;
    }

    this.setData({ deleteModalVisible: true });
  },

  closeDeleteModal() {
    if (this.data.deletingProducts) return;
    this.setData({ deleteModalVisible: false });
  },

  noop() {},

  async confirmBatchDelete() {
    if (this.data.deletingProducts) return;
    const selectedIds = this.data.selectedIds.slice();
    if (!selectedIds.length) {
      this.setData({ deleteModalVisible: false });
      return;
    }

    this.setData({ deletingProducts: true });
    try {
      await productsRepository.deleteProducts(selectedIds);
      await addOperationLog({
        title: "批量删除商品",
        target: `${selectedIds.length} 件商品`,
        type: "商品",
        note: selectedIds.slice(0, 5).join("、")
      });
      this.setData({
        deleteModalVisible: false,
        deletingProducts: false,
        multiSelect: false,
        selectedIds: []
      });
      wx.showToast({ title: "删除成功", icon: "success" });
      await this.loadProducts();
    } catch (error) {
      await addOperationLog({
        title: "批量删除商品",
        target: `${selectedIds.length} 件商品`,
        type: "商品",
        note: formatFailureContext(error, selectedIds.slice(0, 5).join("、")),
        success: false
      });
      this.setData({ deletingProducts: false });
      wx.showToast({ title: "删除失败，请重试", icon: "none" });
    }
  },

  handleBatchStatus() {
    if (!this.data.selectedIds.length) {
      wx.showToast({
        title: "请先选择商品",
        icon: "none"
      });
      return;
    }

    wx.navigateTo({
      url: `/admin/pages/goods/batch-status/batch-status?ids=${this.data.selectedIds.join(",")}`
    });
    this._refreshOnShow = true;
  },

  getSelectedProducts() {
    return (this._allProducts || []).filter((item) => this.data.selectedIds.includes(item.id));
  },

  handleBatchUp() {
    const selectedProducts = this.getSelectedProducts();
    if (selectedProducts.some((item) => ["sold", "settled"].includes(item.displayStatus))) {
      wx.showToast({
        title: "已售出商品请到详情页单独修改状态",
        icon: "none"
      });
      return;
    }

    if (selectedProducts.some((item) => item.displayStatus !== "down")) {
      wx.showToast({
        title: "请仅选择待上架商品后重试",
        icon: "none"
      });
      return;
    }

    wx.showModal({
      title: "确认上架",
      content: `确认将所选 ${selectedProducts.length} 件商品上架吗？`,
      success: async ({ confirm }) => {
        if (!confirm) {
          return;
        }
        try {
          await productsRepository.bulkUpdateStatus(this.data.selectedIds, "up");
          await addOperationLog({
            title: "批量上架商品",
            target: `${this.data.selectedIds.length} 件商品`,
            type: "商品",
            note: this.data.selectedIds.slice(0, 5).join("、")
          });
          wx.showToast({
            title: "状态修改成功",
            icon: "success"
          });
          this.setData({
            multiSelect: false,
            selectedIds: []
          });
          await this.loadProducts();
        } catch (error) {
          await addOperationLog({
            title: "批量上架商品",
            target: `${this.data.selectedIds.length} 件商品`,
            type: "商品",
            note: formatFailureContext(error, this.data.selectedIds.slice(0, 5).join("、")),
            success: false
          });
          wx.showToast({
            title: "状态修改失败",
            icon: "none"
          });
        }
      }
    });
  },

  handleBatchDown() {
    const selectedProducts = this.getSelectedProducts();
    if (selectedProducts.some((item) => ["sold", "settled"].includes(item.displayStatus))) {
      wx.showToast({
        title: "请仅选择可流转的商品后重试",
        icon: "none"
      });
      return;
    }

    if (selectedProducts.some((item) => item.displayStatus !== "up")) {
      wx.showToast({
        title: "请仅选择已上架商品后重试",
        icon: "none"
      });
      return;
    }

    wx.showModal({
      title: "确认下架",
      content: `确认将所选 ${selectedProducts.length} 件商品下架吗？`,
      success: async ({ confirm }) => {
        if (!confirm) {
          return;
        }

        try {
          await productsRepository.bulkUpdateStatus(this.data.selectedIds, "down");
          await addOperationLog({
            title: "批量下架商品",
            target: `${this.data.selectedIds.length} 件商品`,
            type: "商品",
            note: this.data.selectedIds.slice(0, 5).join("、")
          });
          wx.showToast({
            title: "状态修改成功",
            icon: "success"
          });
          this.setData({
            multiSelect: false,
            selectedIds: []
          });
          await this.loadProducts();
        } catch (error) {
          await addOperationLog({
            title: "批量下架商品",
            target: `${this.data.selectedIds.length} 件商品`,
            type: "商品",
            note: formatFailureContext(error, this.data.selectedIds.slice(0, 5).join("、")),
            success: false
          });
          wx.showToast({
            title: "状态修改失败",
            icon: "none"
          });
        }
      }
    });
  },

  handleOpenCreate() {
    wx.showActionSheet({
      itemList: ["单个上传", "批量上传"],
      success: ({ tapIndex }) => {
        if (tapIndex === 0) {
          wx.navigateTo({
            url: "/admin/pages/goods/upload/upload"
          });
          this._refreshOnShow = true;
          return;
        }

        wx.navigateTo({
          url: "/admin/pages/goods/batch-upload/batch-upload"
        });
        this._refreshOnShow = true;
      }
    });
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
    navigateAdminRoot("/admin/pages/users/users");
  },

  goSettings() {
    navigateAdminRoot("/admin/pages/settings/settings");
  }
});
