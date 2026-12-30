
include $(TOPDIR)/rules.mk
PKG_NAME:=luci-app-campus-portal
PKG_VERSION:=2.2.0-mt7981
# APK 的连字符只用于 -r 修订号，平台后缀映射成合法的补丁号。
ifeq ($(CONFIG_USE_APK),y)
  PKG_VERSION:=$(subst -mt,_p,$(PKG_VERSION))
endif
PKG_RELEASE:=1
PKG_LICENSE:=MIT
include $(INCLUDE_DIR)/package.mk
define Package/luci-app-campus-portal
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI for CQUPT campus Portal
  PKGARCH:=all
  DEPENDS:=+luci-base +campus-portal
endef
define Build/Compile
endef
define Package/luci-app-campus-portal/install
	$(CP) ./files/* $(1)/
endef
define Package/luci-app-campus-portal/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
exit 0
endef
$(eval $(call BuildPackage,luci-app-campus-portal))
