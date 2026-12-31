include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-tailscale
PKG_VERSION:=1.1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

# 复用固件原生的 tailscaled、启动脚本和 UCI 配置。
define Package/luci-app-tailscale
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for Tailscale
  PKGARCH:=all
  DEPENDS:=+luci-base +rpcd-mod-ucode +tailscale
endef

define Build/Compile
endef

define Package/luci-app-tailscale/install
	$(INSTALL_DIR) $(1)/usr/libexec/campus-portal-sync.d
	$(CP) ./files/usr/share $(1)/usr/
	$(CP) ./files/www $(1)/
	$(INSTALL_BIN) ./files/usr/libexec/campus-portal-sync.d/10-tailscale $(1)/usr/libexec/campus-portal-sync.d/
endef

# 仅在实机安装时刷新菜单及 RPC 注册。
define Package/luci-app-tailscale/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
exit 0
endef

$(eval $(call BuildPackage,luci-app-tailscale))
