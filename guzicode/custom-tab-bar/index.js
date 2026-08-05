Component({
  data: {
    selected: 0,
    tabs: [
      {
        text: "商品",
        pagePath: "/user/pages/goods/list/list",
        iconPath: "/assets/customer-icons/nav-product.png",
        selectedIconPath: "/assets/customer-icons/nav-product-active.png"
      },
      {
        text: "我的",
        pagePath: "/user/pages/me/index/index",
        iconPath: "/assets/customer-icons/nav-mine.png",
        selectedIconPath: "/assets/customer-icons/nav-mine-active.png"
      }
    ]
  },

  lifetimes: {
    attached() {
      this.syncSelected();
    }
  },

  pageLifetimes: {
    show() {
      this.syncSelected();
    }
  },

  methods: {
    syncSelected() {
      const pages = getCurrentPages();
      const current = pages[pages.length - 1];
      const route = current ? `/${current.route}` : "";
      const selected = this.data.tabs.findIndex((item) => item.pagePath === route);
      if (selected >= 0 && selected !== this.data.selected) {
        this.setData({ selected });
      }
    },

    switchTab(event) {
      const index = Number(event.currentTarget.dataset.index);
      const tab = this.data.tabs[index];
      if (!tab) return;
      this.setData({ selected: index });
      wx.switchTab({
        url: tab.pagePath,
        fail: () => this.syncSelected()
      });
    }
  }
});
