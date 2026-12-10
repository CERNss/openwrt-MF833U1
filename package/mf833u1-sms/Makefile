include $(TOPDIR)/rules.mk

PKG_NAME:=mf833u1-sms
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_ARCH:=all

include $(INCLUDE_DIR)/package.mk

define Package/mf833u1-sms
  SECTION:=net
  CATEGORY:=Network
  TITLE:=ZTE MF833U1 4G Modem CLI & SMS Forwarder (procd)
  DEPENDS:=+python3-light +python3-urllib +python3-openssl +ca-bundle
  PKGARCH:=all
endef

define Package/mf833u1-sms/description
  Control CLI and procd SMS forwarder for ZTE MF833U1 (ZX297520V3) USB LTE modems.
  Supports Feishu, Telegram, Bark, DingTalk, and generic webhooks with UCI config.
endef

define Package/mf833u1-sms/conffiles
/etc/config/mf833u1-sms
endef

define Build/Compile
endef

define Package/mf833u1-sms/install
	$(INSTALL_DIR) $(1)/etc/config $(1)/etc/init.d $(1)/etc/hotplug.d/net $(1)/etc/hotplug.d/usb $(1)/etc/mf833u1-sms $(1)/usr/bin $(1)/usr/libexec/mf833u1-sms
	$(INSTALL_CONF) ./files/etc/config/mf833u1-sms $(1)/etc/config/mf833u1-sms
	$(INSTALL_BIN) ./files/etc/init.d/mf833u1-sms $(1)/etc/init.d/mf833u1-sms
	$(INSTALL_BIN) ./files/etc/hotplug.d/net/99-mf833u1-sms $(1)/etc/hotplug.d/net/99-mf833u1-sms
	$(INSTALL_BIN) ./files/etc/hotplug.d/usb/99-mf833u1-serial $(1)/etc/hotplug.d/usb/99-mf833u1-serial
	$(INSTALL_BIN) ./files/usr/bin/mf833u1-sms $(1)/usr/bin/mf833u1-sms
	$(INSTALL_BIN) ../../mf833u1_ctl.py $(1)/usr/libexec/mf833u1-sms/mf833u1_ctl.py
endef

define Package/mf833u1-sms/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
mkdir -p /etc/mf833u1-sms
chmod 600 /etc/config/mf833u1-sms 2>/dev/null || true
/etc/init.d/mf833u1-sms enable 2>/dev/null || true
exit 0
endef

define Package/mf833u1-sms/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/mf833u1-sms stop 2>/dev/null || true
/etc/init.d/mf833u1-sms disable 2>/dev/null || true
exit 0
endef

$(eval $(call BuildPackage,mf833u1-sms))
