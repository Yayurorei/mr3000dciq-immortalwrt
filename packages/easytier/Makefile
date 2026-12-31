include $(TOPDIR)/rules.mk

PKG_NAME:=easytier
PKG_VERSION:=2.7.2
PKG_RELEASE:=3
PKG_LICENSE:=Apache-2.0
# 只取官方 arm64 发布包中的守护进程和命令行，不编译 Rust 或安装 Web 端。
PKG_SOURCE:=easytier-linux-aarch64-v$(PKG_VERSION).zip
PKG_SOURCE_URL:=https://github.com/EasyTier/EasyTier/releases/download/v$(PKG_VERSION)
PKG_HASH:=61e122eb92a778f8128629ebf4e606ba9f16adf1ca734e0b8a120cef0cd22234

include $(INCLUDE_DIR)/package.mk

# 原样保留发行版 ELF，避免固件工具链再次裁剪。
RSTRIP:=:

define Package/easytier
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=VPN
  TITLE:=EasyTier core and CLI
  DEPENDS:=@aarch64 +kmod-tun +ca-bundle +ucode +ucode-mod-uci
endef

define Package/easytier/conffiles
/etc/config/easytier
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	unzip -oqj $(DL_DIR)/$(PKG_SOURCE) easytier-linux-aarch64/easytier-core easytier-linux-aarch64/easytier-cli -d $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/easytier/install
	$(INSTALL_DIR) $(1)/usr/bin $(1)/usr/libexec $(1)/etc/config $(1)/etc/easytier $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/usr/share/ucode/easytier
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/easytier $(1)/lib/upgrade/keep.d/easytier
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/easytier-core $(PKG_BUILD_DIR)/easytier-cli $(1)/usr/bin/
	$(INSTALL_BIN) ./files/usr/libexec/easytier-run $(1)/usr/libexec/
	$(INSTALL_DATA) ./files/usr/libexec/easytier-validate.uc $(1)/usr/libexec/
	$(INSTALL_DATA) ./files/usr/share/ucode/easytier/*.uc $(1)/usr/share/ucode/easytier/
	$(INSTALL_BIN) ./files/etc/init.d/easytier $(1)/etc/init.d/
	$(INSTALL_CONF) ./files/etc/config/easytier $(1)/etc/config/
endef

$(eval $(call BuildPackage,easytier))
