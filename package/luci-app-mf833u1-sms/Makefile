include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-mf833u1-sms
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_ARCH:=all

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-mf833u1-sms
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for ZTE MF833U1 4G Modem & SMS Forwarder
  DEPENDS:=+mf833u1-sms +luci-base +rpcd
  PKGARCH:=all
endef

define Package/luci-app-mf833u1-sms/description
  LuCI web interface for ZTE MF833U1 4G USB modem status (RF/SIM/TTL),
  SMS inbox/outbox management, and multi-channel SMS forwarder configuration
  (Feishu, Telegram, Bark, DingTalk, and generic Webhook).
endef

define Build/Compile
endef

define Package/luci-app-mf833u1-sms/install
	$(INSTALL_DIR) \
		$(1)/etc/uci-defaults \
		$(1)/usr/libexec/rpcd \
		$(1)/usr/share/luci/menu.d \
		$(1)/usr/share/rpcd/acl.d \
		$(1)/www/luci-static/resources/view/mf833u1-sms
	$(INSTALL_BIN) ./root/etc/uci-defaults/40_luci-mf833u1-sms $(1)/etc/uci-defaults/40_luci-mf833u1-sms
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.mf833u1-sms $(1)/usr/libexec/rpcd/luci.mf833u1-sms
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-mf833u1-sms.json $(1)/usr/share/luci/menu.d/luci-app-mf833u1-sms.json
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-mf833u1-sms.json $(1)/usr/share/rpcd/acl.d/luci-app-mf833u1-sms.json
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/common.js $(1)/www/luci-static/resources/view/mf833u1-sms/common.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/style.css $(1)/www/luci-static/resources/view/mf833u1-sms/style.css
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/overview.js $(1)/www/luci-static/resources/view/mf833u1-sms/overview.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/settings.js $(1)/www/luci-static/resources/view/mf833u1-sms/settings.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/sms.js $(1)/www/luci-static/resources/view/mf833u1-sms/sms.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/esim.js $(1)/www/luci-static/resources/view/mf833u1-sms/esim.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/jsqr.min.js $(1)/www/luci-static/resources/view/mf833u1-sms/jsqr.min.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/mf833u1-sms/logs.js $(1)/www/luci-static/resources/view/mf833u1-sms/logs.js
endef

define Package/luci-app-mf833u1-sms/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/uci-defaults/40_luci-mf833u1-sms ]; then
	/etc/uci-defaults/40_luci-mf833u1-sms && rm -f /etc/uci-defaults/40_luci-mf833u1-sms
fi
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/ 2>/dev/null || true
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null || true
exit 0
endef

define Package/luci-app-mf833u1-sms/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/ 2>/dev/null || true
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null || true
exit 0
endef

$(eval $(call BuildPackage,luci-app-mf833u1-sms))
