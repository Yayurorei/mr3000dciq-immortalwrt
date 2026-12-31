
include $(TOPDIR)/rules.mk
PKG_NAME:=campus-portal
PKG_VERSION:=2.2.0-mt7981
# APK 的连字符只用于 -r 修订号，平台后缀映射成合法的补丁号。
ifeq ($(CONFIG_USE_APK),y)
  PKG_VERSION:=$(subst -mt,_p,$(PKG_VERSION))
endif
PKG_RELEASE:=1
PKG_LICENSE:=MIT
include $(INCLUDE_DIR)/package.mk

define Package/campus-portal
  SECTION:=net
  CATEGORY:=Network
  TITLE:=CQUPT MT7981 dual-mode Portal authentication and native nftables forwarding
  PKGARCH:=all
  DEPENDS:=+lua +lua-cjson +libubus-lua +luci-lib-nixio +rpcd +wget-ssl +ip-full +nftables-json +firewall4 +kmod-macvlan +conntrack +wireless-tools
endef

define Package/campus-portal/conffiles
/etc/config/campus_portal
endef
define Build/Compile
endef
define Package/campus-portal/install
	$(CP) ./files/* $(1)/
	chmod 0755 $(1)/etc/init.d/campus-portal $(1)/usr/libexec/campus-portal-* $(1)/usr/libexec/rpcd/campus-portal
	chmod 0755 $(1)/etc/hotplug.d/iface/90-campus-portal
	$(INSTALL_DIR) $(1)/etc/hotplug.d/net
	$(INSTALL_BIN) ./files/etc/hotplug.d/net/95-campus-portal-tunnel $(1)/etc/hotplug.d/net/
	chmod 0600 $(1)/etc/config/campus_portal
endef
define Package/campus-portal/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
chmod 600 /etc/config/campus_portal
mkdir -p /etc/campus-portal
chmod 700 /etc/campus-portal
/usr/bin/lua /usr/libexec/campus-portal-init || exit 1
# 原生 UCI 暂存不创建旧 journal。保留 procd 触发器，只有总开关启用时才启动进程。
/etc/init.d/campus-portal enable || exit 1
/etc/init.d/campus-portal start
endef
define Package/campus-portal/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
[ "$$1" = upgrade ] && exit 0
[ ! -f /etc/campus-portal/journal.json ] || { echo "Disable and confirm restoration in LuCI before removing campus-portal."; exit 1; }
/etc/init.d/campus-portal stop
/etc/init.d/campus-portal disable
exit 0
endef
$(eval $(call BuildPackage,campus-portal))
