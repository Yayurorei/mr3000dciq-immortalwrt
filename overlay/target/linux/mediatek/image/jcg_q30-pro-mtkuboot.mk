# 复用 Filogic 默认内核和配置中选定的 mt_wifi，不继承原机型的 FIT 卷。
define Device/jcg_q30-pro-mtkuboot
  DEVICE_VENDOR := CMCC
  DEVICE_MODEL := MR3000D-CIq
  DEVICE_ALT0_VENDOR := JCG
  DEVICE_ALT0_MODEL := Q30 PRO
  DEVICE_VARIANT := (MTK U-Boot NMBM layout)
  DEVICE_DTS := mt7981b-jcg-q30-pro-mtkuboot
  DEVICE_DTS_DIR := ../dts-ext
  SUPPORTED_DEVICES += jcg,q30 jcg,q30-pro jcg,q30-pro-mtkuboot
  UBINIZE_OPTS := -E 5
  BLOCKSIZE := 128k
  PAGESIZE := 2048
  KERNEL_IN_UBI := 1
  IMAGE_SIZE := 113152k
  IMAGES := sysupgrade.bin factory.bin
  IMAGE/factory.bin := append-ubi | check-size $$$$(IMAGE_SIZE)
  IMAGE/sysupgrade.bin := sysupgrade-tar | append-metadata
endef
TARGET_DEVICES += jcg_q30-pro-mtkuboot
