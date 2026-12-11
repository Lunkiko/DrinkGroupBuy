import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { radii, sizes, spacing, typeScale } from "../theme/tokens";
import {
  DEFAULT_MAP_FILTERS,
  MIN_CUPS_OPTIONS,
  PICKUP_WITHIN_MINUTES_OPTIONS,
  RADIUS_OPTIONS
} from "../utils/groupBuyActivityMapFilters";
import { ChoiceChip } from "./ChoiceChip";
import { PrimaryButton } from "./PrimaryButton";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";

export function ActivityFilterPanel({
  visible,
  filters,
  onApply,
  onClose,
  hasLocation = true,
  onOpenLocationSettings = null
}) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [draft, setDraft] = useState({ ...DEFAULT_MAP_FILTERS, ...filters });
  // React Native 的 Modal 會把內容掛載到 App.jsx 根層 SafeAreaView 之外的原生覆蓋層，因此不會繼承安全區域的內距。
  // 缺少這裡的處理時，面板底部會貼齊螢幕邊緣，套用按鈕也會落在 Android 的手勢列或返回鍵下方。
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (visible) setDraft({ ...DEFAULT_MAP_FILTERS, ...filters });
  }, [visible, filters]);

  if (!visible && Platform.OS === "web") return null;

  function handleApply() {
    // 若沒有真實 GPS 定位，radiusKm 會從原型的備用座標 mapCenter 計算距離。
    // 此時若仍套用半徑，顯示的「500 公尺內」結果就會與顧客實際位置無關。
    onApply(hasLocation ? draft : { ...draft, radiusKm: null });
  }

  const content = (
      <View style={styles.overlay}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="關閉篩選面板"
          style={styles.backdrop}
          onPress={onClose}
        />
        <View style={[styles.sheet, { paddingBottom: spacing.s24 + insets.bottom }]}>
          <View style={styles.headerRow}>
            <Text style={styles.title}>搜尋偏好</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="關閉"
              onPress={onClose}
              style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
            >
              <View style={styles.closeIcon}>
                <View style={[styles.closeBar, styles.closeBarDown]} />
                <View style={[styles.closeBar, styles.closeBarUp]} />
              </View>
            </Pressable>
          </View>

          {/* 選項按鈕高 44px。在螢幕較短或系統字體較大的手機上，選項區可能比面板還高，
             因此只讓選項區捲動，標題與套用按鈕會維持在畫面上。 */}
          <ScrollView style={styles.options} contentContainerStyle={styles.optionsContent}>
            <View style={styles.toggleRow}>
              <Text style={styles.rowLabel}>只看招募中</Text>
              <Switch
                accessibilityLabel="只看招募中"
                value={draft.recruitingOnly}
                onValueChange={(next) => setDraft((current) => ({ ...current, recruitingOnly: next }))}
                trackColor={{ true: colors.accent, false: colors.lineInput }}
                thumbColor={colors.page}
                activeThumbColor={colors.page}
              />
            </View>

            <View style={styles.block}>
              <Text style={styles.blockLabel}>搜尋半徑</Text>
              {!hasLocation ? (
                <View style={styles.locationHintRow}>
                  <Text style={styles.blockHint}>需要開啟定位權限才能依距離篩選。</Text>
                  {onOpenLocationSettings ? (
                    <PrimaryButton label="前往設定開啟" onPress={onOpenLocationSettings} variant="secondary" />
                  ) : null}
                </View>
              ) : null}
              <View style={styles.optionRow}>
                {RADIUS_OPTIONS.map((option) => (
                  <SegmentButton
                    key={option.label}
                    label={option.label}
                    active={hasLocation && draft.radiusKm === option.value}
                    disabled={!hasLocation}
                    onPress={() => setDraft((current) => ({ ...current, radiusKm: option.value }))}
                  />
                ))}
              </View>
            </View>

            <View style={styles.block}>
              <Text style={styles.blockLabel}>優惠門檻</Text>
              <View style={styles.optionRow}>
                {MIN_CUPS_OPTIONS.map((option) => (
                  <SegmentButton
                    key={option.label}
                    label={option.label}
                    active={draft.minCups === option.value}
                    onPress={() => setDraft((current) => ({ ...current, minCups: option.value }))}
                  />
                ))}
              </View>
            </View>

            <View style={styles.block}>
              <Text style={styles.blockLabel}>取餐時間</Text>
              <View style={styles.optionRow}>
                {PICKUP_WITHIN_MINUTES_OPTIONS.map((option) => (
                  <SegmentButton
                    key={option.label}
                    label={option.label}
                    active={draft.pickupWithinMinutes === option.value}
                    onPress={() => setDraft((current) => ({ ...current, pickupWithinMinutes: option.value }))}
                  />
                ))}
              </View>
            </View>
          </ScrollView>

          <PrimaryButton label="套用篩選條件" onPress={handleApply} />
        </View>
      </View>
  );

  // 網頁版 Modal 直接將內容掛載到 document.body，會跳出 App.jsx 的手機外框模型（phoneFrame View）。
  // 外框的 overflow:hidden 只會裁切自身的 DOM 後代元素，所以面板原本會佔滿整個瀏覽器視窗的寬度。
  // 原生版的整個螢幕就是 App，沒有模擬手機外框，因此仍使用 Modal。
  if (Platform.OS === "web") {
    return <View style={StyleSheet.absoluteFillObject}>{content}</View>;
  }

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      {content}
    </Modal>
  );
}

// 單選群組中的一個選項，由 ChoiceChip 繪製已選取、未選取及停用樣式。
function SegmentButton({ label, active, onPress, disabled = false }) {
  return <ChoiceChip disabled={disabled} label={label} onPress={onPress} role="radio" selected={active} />;
}

const ICON_SIZE = spacing.s24;

const makeStyles = (colors) => StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end"
  },
  // 半透明遮罩使用 `text` 顏色。遮罩放在背景按鈕上，讓上方的面板維持完全不透明。
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.text,
    opacity: 0.45
  },
  sheet: {
    maxHeight: "88%",
    gap: spacing.s20,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    backgroundColor: colors.page,
    paddingHorizontal: spacing.s20,
    paddingTop: spacing.s20,
    paddingBottom: spacing.s24
  },
  headerRow: {
    minHeight: sizes.tap,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  title: {
    ...typeScale.sectionTitle,
    color: colors.text
  },
  // 可點按區域為 44px，負外距讓畫出的叉號與面板的右內距對齊。
  closeButton: {
    minWidth: sizes.tap,
    minHeight: sizes.tap,
    marginRight: -spacing.s12,
    alignItems: "center",
    justifyContent: "center"
  },
  closeIcon: {
    width: ICON_SIZE,
    height: ICON_SIZE
  },
  closeBar: {
    position: "absolute",
    top: (ICON_SIZE - sizes.stroke) / 2,
    left: 0,
    width: ICON_SIZE,
    height: sizes.stroke,
    borderRadius: sizes.stroke / 2,
    backgroundColor: colors.text
  },
  closeBarDown: {
    transform: [{ rotate: "45deg" }]
  },
  closeBarUp: {
    transform: [{ rotate: "-45deg" }]
  },
  pressed: {
    opacity: 0.8
  },
  options: {
    flexShrink: 1
  },
  optionsContent: {
    gap: spacing.s20
  },
  toggleRow: {
    minHeight: sizes.tap,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: spacing.s12,
    borderBottomWidth: sizes.stroke,
    borderBottomColor: colors.lineDecor
  },
  rowLabel: {
    ...typeScale.body,
    fontWeight: typeScale.label.fontWeight,
    color: colors.text
  },
  block: {
    gap: spacing.s12
  },
  blockLabel: {
    ...typeScale.body,
    fontWeight: typeScale.label.fontWeight,
    color: colors.text
  },
  locationHintRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.s8
  },
  blockHint: {
    flex: 1,
    ...typeScale.caption,
    color: colors.textSecondary
  },
  optionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.s8
  }
});
