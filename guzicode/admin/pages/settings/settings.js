const session = require("../../../utils/session");
const { addOperationLog, formatFailureContext } = require("../../../utils/adminSettings");
const { navigateAdminRoot } = require("../../../utils/adminNavigation");
const { debounce } = require("../../../utils/debounce");
const dataAccessService = require("../../../utils/dataAccessService");
const productsRepository = require("../../../utils/productsRepository");
const usersRepository = require("../../../utils/usersRepository");
const authService = require("../../../utils/authService");
const { getRecordedSettledQuantity, reconcileDatabaseInventory } = require("../../../utils/settlementPresentation");

function getExpectedStatus(product, inventory) {
  if (inventory.remainingCount > 0) return product.status === "down" ? "down" : "up";
  return inventory.soldCount > 0 ? "sold" : (inventory.settledCount > 0 ? "settled" : product.status);
}

function batchesDiffer(currentBatches, nextBatches) {
  const current = Array.isArray(currentBatches) ? currentBatches : [];
  const next = Array.isArray(nextBatches) ? nextBatches : [];
  if (current.length !== next.length) return true;
  return next.some((batch, index) => {
    const oldBatch = current[index] || {};
    return Number(oldBatch.qty || 0) !== Number(batch.qty || 0)
      || Number(oldBatch.settledQty || 0) !== Number(batch.settledQty || 0);
  });
}

function normalizeRecoveryText(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "");
}

const AUGUST_SECOND_RECOVERIES = [
  {
    recoveryKey: "poster_20260802_0953_yuxiaosi",
    settlementNo: "JS20260802095300R1",
    transferTime: "2026-08-02 09:53:00",
    gross: 50,
    commission: 10,
    payable: 40,
    items: [
      { role: "命运之路", series: "命运之路", type: "盲盒", quantity: 1, price: 20 },
      { role: "小丑", series: "神谕系列", type: "流麻", quantity: 1, price: 20 },
      { role: "孙翔", series: "共生光华", type: "立牌", quantity: 1, price: 10 }
    ]
  },
  {
    recoveryKey: "poster_20260802_1000_yuxiaosi",
    settlementNo: "JS20260802100000R2",
    transferTime: "2026-08-02 10:00:00",
    gross: 40,
    commission: 8,
    payable: 32,
    items: [
      { role: "伦纳德克莱恩会面", series: "gw赏序列9", type: "镭射票", quantity: 2, price: 20 }
    ]
  }
];

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    contentPaddingTop: 64,
    profile: {
      name: "谷圈星社 · 管理员",
      account: "admin@guquan",
      roleLabel: "超级管理员",
      initial: "谷"
    },
    systemItems: [
      {
        key: "ip-groups",
        title: "IP管理",
        subtitle: "新增IP、调整商品归属、删除IP",
        accentClass: "setting-icon--rose",
        iconText: "IP"
      },
      {
        key: "shop-channels",
        title: "购买店铺",
        subtitle: "配置商品详情页「在哪里买」",
        accentClass: "setting-icon--peach",
        iconText: "店"
      },
      {
        key: "operation-log",
        title: "操作日志",
        subtitle: "操作记录、异常行为追溯",
        accentClass: "setting-icon--violet",
        iconText: "记"
      },
      {
        key: "data-backup",
        title: "数据备份",
        subtitle: "最近备份、自动 / 手动",
        accentClass: "setting-icon--blue",
        iconText: "备"
      },
      {
        key: "export-data",
        title: "导出数据",
        subtitle: "用户 / 商品 / 统计 · Excel",
        accentClass: "setting-icon--mint",
        iconText: "导"
      },
      {
        key: "inventory-audit",
        title: "库存校验",
        subtitle: "检查售出、结算与剩余库存",
        accentClass: "setting-icon--amber",
        iconText: "验"
      },
      {
        key: "missing-settlement-audit",
        title: "缺失结算检查",
        subtitle: "查找已结算但没有结算明细的商品",
        accentClass: "setting-icon--red",
        iconText: "缺"
      }
    ],
    auditingInventory: false
  },

  onLoad() {
    this.goStats = debounce(this.goStats.bind(this), 500);
    this.goGoods = debounce(this.goGoods.bind(this), 500);
    this.goUsers = debounce(this.goUsers.bind(this), 500);
    this.goSettings = debounce(this.goSettings.bind(this), 500);
    this.openSettingDetail = debounce(this.openSettingDetail.bind(this), 500);
    this.handleLogout = debounce(this.handleLogout.bind(this), 800);
  },

  onShow() {
    const currentSession = session.getSession();
    if (!currentSession || currentSession.role !== "admin") {
      wx.reLaunch({
        url: "/auth/pages/entry/entry"
      });
      return;
    }

    const sysInfo = wx.getSystemInfoSync();
    const menuBtn = wx.getMenuButtonBoundingClientRect();
    const statusBarHeight = sysInfo.statusBarHeight || 20;
    const capGap = menuBtn ? (menuBtn.top - statusBarHeight) * 2 : 8;
    const navBarHeight = menuBtn ? menuBtn.height + capGap : 44;
    const contentPaddingTop = statusBarHeight + navBarHeight;

    this.setData({
      statusBarHeight,
      navBarHeight,
      contentPaddingTop,
      profile: {
        name: "谷圈星社 · 管理员",
        account: `${currentSession.account}@guquan`,
        roleLabel: "超级管理员",
        initial: "谷"
      }
    });
  },

  goStats() {
    navigateAdminRoot("/admin/pages/stats/stats");
  },

  goGoods() {
    navigateAdminRoot("/admin/pages/goods/list/list");
  },

  goUsers() {
    navigateAdminRoot("/admin/pages/users/users");
  },

  goSettings() {
    navigateAdminRoot("/admin/pages/settings/settings");
  },

  openSettingDetail(event) {
    const { key } = event.currentTarget.dataset;
    if (key === "inventory-audit") {
      this.runInventoryAudit();
      return;
    }
    if (key === "missing-settlement-audit") {
      this.runMissingSettlementAudit();
      return;
    }
    const routeMap = {
      "ip-groups": "/admin/pages/settings/ip-groups/ip-groups",
      "shop-channels": "/admin/pages/settings/shop-channels/shop-channels",
      "operation-log": "/admin/pages/settings/operation-log/operation-log",
      "data-backup": "/admin/pages/settings/data-backup/data-backup",
      "export-data": "/admin/pages/settings/export-data/export-data"
    };
    const url = routeMap[key];
    if (!url) {
      return;
    }
    wx.navigateTo({ url });
  },

  async runInventoryAudit() {
    if (this.data.auditingInventory) return;
    this.setData({ auditingInventory: true });
    wx.showLoading({ title: "正在校验", mask: true });
    try {
      const [products, settlementRecords] = await Promise.all([
        dataAccessService.fetchAll("products", {
          orderByField: "",
          fields: {
            _id: true,
            id: true,
            role: true,
            price: true,
            status: true,
            totalQuantity: true,
            soldCount: true,
            settledCount: true,
            soldBatches: true,
            createdAt: true,
            updatedAt: true
          }
        }),
        dataAccessService.fetchAll("settlement_records", {
          orderByField: "",
          fields: { _id: true, settlementItems: true }
        })
      ]);
      const anomalies = products.map((product) => {
        const inventory = reconcileDatabaseInventory(product, settlementRecords);
        const status = getExpectedStatus(product, inventory);
        const changed = Number(product.soldCount || 0) !== inventory.soldCount
          || Number(product.settledCount || 0) !== inventory.settledCount
          || status !== product.status
          || batchesDiffer(product.soldBatches, inventory.soldBatches);
        return changed ? { product, inventory, status } : null;
      }).filter(Boolean);
      wx.hideLoading();

      if (!anomalies.length) {
        wx.showModal({
          title: "校验完成",
          content: `已检查 ${products.length} 个商品，未发现库存异常。`,
          showCancel: false
        });
        await addOperationLog({
          title: "执行库存校验",
          target: `${products.length} 个商品`,
          type: "库存",
          note: "未发现异常"
        });
        return;
      }

      const preview = anomalies.slice(0, 4).map(({ product, inventory }) => (
        `${product.role || product.id || "商品"}：剩余 ${inventory.remainingCount}，待结算 ${inventory.soldCount}，已结算 ${inventory.settledCount}`
      )).join("\n");
      wx.showModal({
        title: `发现 ${anomalies.length} 个异常商品`,
        content: `${preview}${anomalies.length > 4 ? `\n等 ${anomalies.length} 个商品` : ""}\n\n是否按结算记录批量修复？`,
        confirmText: "批量修复",
        cancelText: "暂不修复",
        success: async ({ confirm }) => {
          if (!confirm) return;
          wx.showLoading({ title: "正在修复", mask: true });
          try {
            for (let index = 0; index < anomalies.length; index += 20) {
              const chunk = anomalies.slice(index, index + 20);
              await productsRepository.bulkUpdateProducts(chunk.map(({ product, inventory, status }) => ({
                id: product.id,
                data: {
                  soldCount: inventory.soldCount,
                  settledCount: inventory.settledCount,
                  soldBatches: inventory.soldBatches,
                  status
                }
              })));
            }
            wx.hideLoading();
            await addOperationLog({
              title: "批量修复库存",
              target: `${anomalies.length} 个商品`,
              type: "库存",
              note: "按结算记录修正待结算、已结算及剩余库存"
            });
            wx.showModal({ title: "修复完成", content: `已修复 ${anomalies.length} 个商品。`, showCancel: false });
          } catch (error) {
            wx.hideLoading();
            wx.showToast({ title: "修复失败，请重试", icon: "none" });
          }
        }
      });
    } catch (error) {
      wx.hideLoading();
      const reason = formatFailureContext(error);
      console.error("runInventoryAudit failed:", error);
      wx.showModal({
        title: "库存校验失败",
        content: reason || "请检查网络和云函数部署后重试。",
        showCancel: false
      });
    } finally {
      this.setData({ auditingInventory: false });
    }
  },

  async runMissingSettlementAudit() {
    if (this.data.auditingInventory) return;
    this.setData({ auditingInventory: true });
    wx.showLoading({ title: "正在检查", mask: true });
    try {
      const [products, settlementRecords] = await Promise.all([
        dataAccessService.fetchAll("products", {
          orderByField: "",
          fields: {
            _id: true,
            id: true,
            role: true,
            series: true,
            owner: true,
            totalQuantity: true,
            settledCount: true
          }
        }),
        dataAccessService.fetchAll("settlement_records", {
          orderByField: "",
          fields: { _id: true, date: true, settlementNo: true, settlementItems: true }
        })
      ]);
      const missing = products.map((product) => {
        const totalQuantity = Math.max(0, Number(product.totalQuantity || 0));
        const rawSettledCount = Math.max(0, Number(product.settledCount || 0));
        const productSettled = Math.min(totalQuantity, rawSettledCount);
        const recordedSettled = getRecordedSettledQuantity(product, settlementRecords);
        const missingQuantity = Math.max(0, productSettled - recordedSettled);
        return missingQuantity > 0 ? { product, productSettled, recordedSettled, missingQuantity } : null;
      }).filter(Boolean);
      wx.hideLoading();

      if (!missing.length) {
        wx.showModal({
          title: "检查完成",
          content: `已检查 ${products.length} 个商品，未发现缺失结算明细。`,
          showCancel: false
        });
        return;
      }

      const lines = missing.map(({ product, productSettled, recordedSettled, missingQuantity }, index) => (
        `${index + 1}. ${product.id || product._id}｜${product.role || "-"} · ${product.series || "-"}｜寄售人：${product.owner || "-"}｜商品已结算${productSettled}件｜记录${recordedSettled}件｜疑似缺失${missingQuantity}件`
      ));
      const preview = lines.slice(0, 5).join("\n");
      wx.showModal({
        title: `发现 ${missing.length} 个疑似商品`,
        content: `${preview}${missing.length > 5 ? `\n等 ${missing.length} 个商品` : ""}\n\n本次只检查，不会修改数据库。`,
        confirmText: "复制清单",
        cancelText: "关闭",
        success: ({ confirm }) => {
          if (!confirm) return;
          wx.setClipboardData({ data: lines.join("\n") });
        }
      });
      await addOperationLog({
        title: "检查缺失结算记录",
        target: `${missing.length} 个疑似商品`,
        type: "结算",
        note: `共检查 ${products.length} 个商品，仅生成清单，未修改数据库`
      });
    } catch (error) {
      wx.hideLoading();
      console.error("runMissingSettlementAudit failed:", error);
      wx.showModal({
        title: "检查失败",
        content: formatFailureContext(error),
        showCancel: false
      });
    } finally {
      this.setData({ auditingInventory: false });
    }
  },

  async recoverAugustSecondSettlements() {
    if (this.data.auditingInventory) return;
    wx.showModal({
      title: "补录两笔结算记录",
      content: "将按结算图片补录 2026-08-02 09:53 和 10:00 两笔记录，共5件，商品总额 ¥90，应付 ¥72。已存在的记录会自动跳过。",
      confirmText: "确认补录",
      cancelText: "取消",
      success: async ({ confirm }) => {
        if (!confirm) return;
        this.setData({ auditingInventory: true });
        wx.showLoading({ title: "正在补录", mask: true });
        try {
          const [users, products, records] = await Promise.all([
            usersRepository.listUsers(),
            dataAccessService.fetchAll("products", {
              orderByField: "",
              fields: {
                _id: true, id: true, ownerUserId: true, owner: true, role: true, series: true,
                type: true, customType: true, price: true, totalQuantity: true, soldBatches: true
              }
            }),
            dataAccessService.fetchAll("settlement_records", {
              orderByField: "",
              fields: {
                _id: true, recoveryKey: true, settlementNo: true, userId: true, userNickname: true,
                date: true, items: true, gross: true, payable: true, settlementItems: true
              }
            })
          ]);
          const matchedUsers = users.filter((user) => normalizeRecoveryText(user.nickname) === normalizeRecoveryText("渝晓思"));
          if (matchedUsers.length !== 1) throw new Error(`无法唯一匹配寄售用户“渝晓思”（匹配到 ${matchedUsers.length} 个）`);
          const user = matchedUsers[0];
          let addedCount = 0;
          let skippedCount = 0;

          for (const recovery of AUGUST_SECOND_RECOVERIES) {
            // 同一天、同一用户可以产生多笔内容完全相同的有效结算。
            // 这里只使用稳定的唯一标识判重，不能再按日期、用户、金额或商品数推断重复。
            const exists = records.some((record) => record.recoveryKey === recovery.recoveryKey
              || record.settlementNo === recovery.settlementNo);
            if (exists) {
              skippedCount += 1;
              continue;
            }

            const settlementItems = recovery.items.map((recoveryItem) => {
              const candidates = products.filter((product) => (
                normalizeRecoveryText(product.role) === normalizeRecoveryText(recoveryItem.role)
                && normalizeRecoveryText(product.series) === normalizeRecoveryText(recoveryItem.series)
                && normalizeRecoveryText(product.customType || product.type) === normalizeRecoveryText(recoveryItem.type)
                && (String(product.ownerUserId || "") === String(user._id || user.id || "")
                  || normalizeRecoveryText(product.owner) === normalizeRecoveryText("渝晓思"))
              ));
              if (candidates.length !== 1) {
                const candidateIds = candidates.map((item) => item.id || item._id).filter(Boolean).join("、");
                throw new Error(`无法唯一匹配商品“${recoveryItem.role} · ${recoveryItem.series} · ${recoveryItem.type}”（匹配到 ${candidates.length} 个${candidateIds ? `：${candidateIds}` : ""}）`);
              }
              const product = candidates[0];
              const quantity = recoveryItem.quantity;
              const price = recoveryItem.price;
              return {
                id: product._id || product.id,
                productId: product.id,
                role: product.role,
                productSeries: product.series,
                title: `${product.role || ""} · ${product.series || ""}`.trim(),
                type: product.customType || product.type || "-",
                soldQty: quantity,
                price,
                totalPrice: price * quantity,
                saleAmount: price * quantity,
                payableAmount: price * quantity * 0.8,
                rate: 20,
                rateFraction: 0.2,
                batchIndex: 0,
                recoveredFromPoster: true
              };
            });
            const createdAt = new Date(recovery.transferTime.replace(" ", "T") + "+08:00");
            await dataAccessService.addDoc("settlement_records", {
              recoveryKey: recovery.recoveryKey,
              recoverySource: "结算图片人工补录",
              settlementNo: recovery.settlementNo,
              userId: user._id || user.id,
              userNickname: user.nickname,
              userAccount: user.account || "",
              date: "2026-08-02",
              month: "2026 · 08",
              items: settlementItems.reduce((sum, item) => sum + item.soldQty, 0),
              gross: recovery.gross,
              commission: recovery.commission,
              payable: recovery.payable,
              actualIncome: recovery.gross,
              settlementItems,
              vouchers: [],
              transferTime: recovery.transferTime,
              transferNote: `谷物手账结算款-${user.nickname}（根据结算图片补录）`,
              createdAt,
              updatedAt: new Date()
            });
            addedCount += 1;
          }

          await addOperationLog({
            title: "补录缺失结算记录",
            target: "渝晓思 · 2026-08-02",
            type: "结算",
            note: `新增 ${addedCount} 笔，跳过已存在 ${skippedCount} 笔；依据结算图片补录`
          });
          wx.hideLoading();
          wx.showModal({
            title: "补录完成",
            content: `新增 ${addedCount} 笔，已存在并跳过 ${skippedCount} 笔。请重新检查结算金额。`,
            showCancel: false
          });
        } catch (error) {
          wx.hideLoading();
          console.error("recoverAugustSecondSettlements failed:", error);
          wx.showModal({
            title: "补录失败",
            content: String(error && (error.message || error.errMsg) || "未知错误"),
            showCancel: false
          });
        } finally {
          this.setData({ auditingInventory: false });
        }
      }
    });
  },

  async removeAugustSecondRecoveries() {
    if (this.data.auditingInventory) return;
    wx.showModal({
      title: "撤销两条误补录",
      content: "只删除带本次专用补录标识的 09:53（¥50）和 10:00（¥40）两条记录，原有结算记录不会删除。",
      confirmText: "确认撤销",
      cancelText: "取消",
      success: async ({ confirm }) => {
        if (!confirm) return;
        this.setData({ auditingInventory: true });
        wx.showLoading({ title: "正在撤销", mask: true });
        try {
          const recoveryKeys = AUGUST_SECOND_RECOVERIES.map((item) => item.recoveryKey);
          const records = await dataAccessService.fetchAll("settlement_records", {
            where: { recoveryKey: recoveryKeys },
            orderByField: ""
          });
          const targets = records.filter((record) => recoveryKeys.includes(record.recoveryKey));
          for (const record of targets) {
            await dataAccessService.removeDocById("settlement_records", record._id || record.id);
          }
          await addOperationLog({
            title: "撤销误补录结算记录",
            target: "渝晓思 · 2026-08-02",
            type: "结算",
            note: `删除 ${targets.length} 条带专用 recoveryKey 的误补录记录；保留原始结算记录`
          });
          wx.hideLoading();
          wx.showModal({
            title: "撤销完成",
            content: `已删除 ${targets.length} 条误补录记录。原始结算记录已保留。`,
            showCancel: false
          });
        } catch (error) {
          wx.hideLoading();
          console.error("removeAugustSecondRecoveries failed:", error);
          wx.showModal({
            title: "撤销失败",
            content: String(error && (error.message || error.errMsg) || "未知错误"),
            showCancel: false
          });
        } finally {
          this.setData({ auditingInventory: false });
        }
      }
    });
  },

  handleLogout() {
    wx.showModal({
      title: "退出登录",
      content: "确认退出当前账号吗？",
      confirmText: "退出",
      cancelText: "取消",
      success: async (res) => {
        if (!res.confirm) {
          return;
        }

        addOperationLog({
          title: "退出登录",
          target: currentSessionLabel(this.data.profile),
          type: "登录",
          note: "管理员主动退出系统"
        });
        try {
          await authService.adminLogout();
        } catch (error) {
          console.warn("管理员服务端会话撤销失败，将继续清除本地登录态", error);
        }
        session.clearSession();

        wx.showToast({
          title: "已退出登录",
          icon: "success"
        });

        setTimeout(() => {
          wx.reLaunch({
            url: "/auth/pages/entry/entry"
          });
        }, 300);
      }
    });
  }
});

function currentSessionLabel(profile) {
  return profile && profile.account ? profile.account : "admin";
}
