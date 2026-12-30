include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-natpierce
PKG_VERSION:=26.8.22
PKG_RELEASE:=1
PKG_LICENSE:=GPL-3.0-only AND Proprietary
# 上游标签归档内还有一层同名目录。只打包 LuCI 和服务，跳过联网 postinst。
PKG_SOURCE:=$(PKG_NAME)-$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://codeload.github.com/natpierce/luci-app-natpierce/tar.gz/refs/tags
PKG_SOURCE_URL_FILE:=v$(PKG_VERSION)
PKG_HASH:=798a81096965bd7640687a175fde00cf60a443e3d0791fc8ae8ed9a4d48684aa
NAT_VERSION:=1.06
NAT_ARCHIVE:=natpierce-arm64-v$(NAT_VERSION).tar.gz

include $(INCLUDE_DIR)/package.mk

# 保留官方二进制的完整内容。
RSTRIP:=:

define Package/luci-app-natpierce
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Natpierce with offline arm64 binary
  DEPENDS:=@aarch64 +luci-base +luci-lib-nixio +luci-compat +kmod-tun +curl
endef

define Package/luci-app-natpierce/conffiles
/etc/config/natpierce
endef

# 让 make download 和离线构建共用同一份已校验的二进制归档。
define Download/natpierce
  FILE:=$(NAT_ARCHIVE)
  URL:=https://github.com/natpierce/update_resources/releases/download/v$(NAT_VERSION)
  HASH:=183f5c18255591c7bf43a910919d4364425b1636ac5d4eeb5e116c55f51b88e3
endef
$(eval $(call Download,natpierce))

define Build/Prepare
	$(call Build/Prepare/Default)
	# 先解压到独立临时目录再按文件名定位，兼容归档内带或不带 ./ 前缀的条目。
	rm -rf $(PKG_BUILD_DIR)/nat-bin
	mkdir -p $(PKG_BUILD_DIR)/nat-bin
	tar -xzf $(DL_DIR)/$(NAT_ARCHIVE) -C $(PKG_BUILD_DIR)/nat-bin
	bin_path="$$(find $(PKG_BUILD_DIR)/nat-bin -type f -name natpierce | head -n 1)"; \
	test -n "$$bin_path" && cp "$$bin_path" $(PKG_BUILD_DIR)/natpierce
	$(SED) "s/current_version 'N\/A'/current_version 'v$(NAT_VERSION)'/" $(PKG_BUILD_DIR)/$(PKG_NAME)/root/etc/config/natpierce
endef

define Build/Compile
endef

define Package/luci-app-natpierce/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci $(1)/usr/share/natpierce $(1)/etc/config $(1)/etc/init.d
	$(CP) $(PKG_BUILD_DIR)/$(PKG_NAME)/luasrc/* $(1)/usr/lib/lua/luci/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/$(PKG_NAME)/root/etc/config/natpierce $(1)/etc/config/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/$(PKG_NAME)/root/etc/init.d/natpierce $(1)/etc/init.d/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/$(PKG_NAME)/root/usr/share/natpierce/*.sh $(1)/usr/share/natpierce/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/natpierce $(1)/usr/share/natpierce/natpierce
endef

# 仅刷新本地 LuCI 缓存，绝不在安装阶段联网下载主程序。
define Package/luci-app-natpierce/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/luci-indexcache.*
rm -rf /tmp/luci-modulecache/
killall -HUP rpcd 2>/dev/null || true
exit 0
endef

$(eval $(call BuildPackage,luci-app-natpierce))
