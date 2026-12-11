import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AVATAR_OPTIONS, DrinkAvatarArt } from "./DrinkAvatarArt";
import { getAvatarOption } from "./avatarOptions";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import { maxFontSizeMultiplier, radii, sizes, spacing, typeScale } from "../theme/tokens";

const AVATAR_ROWS = Array.from({ length: Math.ceil(AVATAR_OPTIONS.length / 4) }, (_, row) => (
  AVATAR_OPTIONS.slice(row * 4, row * 4 + 4)
));

// 在 ProfileEditModal 自己的 Modal 裡以覆蓋層顯示。巢狀使用兩個原生 Modal 容易引發 Android 返回鍵或圖層堆疊問題。
export function AvatarPickerModal({ visible, selectedKey, onSelect, onClose }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const displayedKey = selectedKey ? getAvatarOption(selectedKey).key : null;

  if (!visible) return null;

  return (
    <View style={styles.overlay}>
      <Pressable accessibilityRole="button" accessibilityLabel="關閉頭像庫" onPress={onClose} style={styles.backdrop} />
      <View style={styles.panel}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>選擇頭像</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="關閉" onPress={onClose} style={styles.closeButton}>
            <Ionicons name="close" size={22} color={colors.textSecondary} />
          </Pressable>
        </View>
        <ScrollView style={styles.gridScroll} contentContainerStyle={styles.grid}>
          {AVATAR_ROWS.map((row) => (
            <View key={row[0].key} style={styles.row}>
              {row.map((item) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`選擇頭像：${item.label}`}
                  accessibilityState={{ selected: displayedKey === item.key }}
                  key={item.key}
                  onPress={() => onSelect(item.key)}
                  style={[styles.option, displayedKey === item.key && styles.optionSelected]}
                >
                  <DrinkAvatarArt avatarKey={item.key} size={44} />
                  <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.optionLabel}>{item.label}</Text>
                </Pressable>
              ))}
            </View>
          ))}
        </ScrollView>
      </View>
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: "center", paddingHorizontal: spacing.s20 },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.text, opacity: 0.45 },
  panel: { width: "100%", minHeight: "60%", maxHeight: "88%", gap: spacing.s16, padding: spacing.s20, borderWidth: sizes.stroke, borderColor: colors.lineDecor, borderRadius: radii.lg, backgroundColor: colors.page },
  header: { minHeight: sizes.tap, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { ...typeScale.screenTitle, color: colors.text },
  closeButton: { width: sizes.tap, height: sizes.tap, alignItems: "center", justifyContent: "center" },
  gridScroll: { flexShrink: 1 },
  grid: { gap: spacing.s8 },
  row: { flexDirection: "row", gap: spacing.s4 },
  option: { flex: 1, minWidth: 0, minHeight: sizes.tap, alignItems: "center", gap: spacing.s4, paddingVertical: spacing.s8, borderWidth: sizes.stroke, borderColor: "transparent", borderRadius: radii.sm },
  optionSelected: { borderColor: colors.accent, backgroundColor: colors.recess },
  optionLabel: { ...typeScale.caption, color: colors.textSecondary, textAlign: "center" },
});
