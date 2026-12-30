include $(TOPDIR)/rules.mk

PKG_NAME:=tunnel-hnat-bypass
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/tunnel-hnat-bypass
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Tunnel exception bit for MediaTek HNAT
  DEPENDS:=+nftables-json +flock
  PKGARCH:=all
endef

define Package/tunnel-hnat-bypass/conffiles
/etc/config/tunnel_bypass
endef

# 纯脚本包，在安装阶段明确设置权限，兼容 Windows 工作区。
define Build/Compile
endef

define Package/tunnel-hnat-bypass/install
	$(CP) ./files/* $(1)/
	chmod 0755 $(1)/etc/init.d/tunnel-hnat-bypass $(1)/usr/sbin/tunnel-hnat-bypass $(1)/etc/hotplug.d/net/95-tunnel-hnat-bypass
endef

$(eval $(call BuildPackage,tunnel-hnat-bypass))
