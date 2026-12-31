include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-easytier
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-easytier
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI for EasyTier
  PKGARCH:=all
  DEPENDS:=+luci-base +rpcd-mod-ucode +ucode-mod-rtnl +easytier
endef

define Build/Compile
endef

define Package/luci-app-easytier/install
	$(INSTALL_DIR) $(1)/usr/libexec/campus-portal-sync.d
	$(CP) ./files/usr/share $(1)/usr/
	$(CP) ./files/www $(1)/
	$(INSTALL_BIN) ./files/usr/libexec/campus-portal-sync.d/20-easytier $(1)/usr/libexec/campus-portal-sync.d/
endef

define Package/luci-app-easytier/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
# 在线安装后刷新菜单和 RPC 方法。
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
exit 0
endef

$(eval $(call BuildPackage,luci-app-easytier))
