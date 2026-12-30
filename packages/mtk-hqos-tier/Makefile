include $(TOPDIR)/rules.mk

PKG_NAME:=mtk-hqos-tier
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/mtk-hqos-tier
  SECTION:=net
  CATEGORY:=Network
  TITLE:=MT7981B four-tier hardware QoS
  DEPENDS:=+nftables-json +kmod-mediatek_hnat +flock
  PKGARCH:=all
endef

define Package/mtk-hqos-tier/conffiles
/etc/config/hqos_tier
endef

# 纯脚本包，在安装阶段明确设置权限，兼容 Windows 工作区。
define Build/Compile
endef

define Package/mtk-hqos-tier/install
	$(CP) ./files/* $(1)/
	chmod 0755 $(1)/etc/init.d/hqos-tier $(1)/usr/sbin/hqos-tier-ctl
endef

$(eval $(call BuildPackage,mtk-hqos-tier))
