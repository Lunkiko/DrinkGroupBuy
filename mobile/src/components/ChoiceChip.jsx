import { Pressable, StyleSheet, Text } from "react-native";
import { radii, sizes, spacing, typeScale } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";

// 可從一組膠囊形按鈕中選擇（例如飲料尺寸、分類、頁籤或篩選條件）。已選取時採用頁面底色和 2px 強調色邊框（見 docs/ui-style-guide.md 規則 2），
// 未選取時使用凹槽底色。兩種狀態字重相同，不用粗體的原因見下方 selectedLabel。
// `role` 是無障礙角色，單選用 "radio"，複選用 "checkbox"，頁籤列用 "tab"，其餘用 "button"。
export function ChoiceChip({ label, selected = false, onPress, disabled = false, role = "button", accessibilityLabel, style }) {
  const styles = useThemedStyles(makeStyles);
  const isChecked = role === "radio" || role === "checkbox";

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={role}
      accessibilityState={{ disabled, ...(isChecked ? { checked: selected } : { selected }) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        selected && styles.selected,
        disabled && styles.disabled,
        style,
        pressed && !disabled && styles.pressed
      ]}
    >
      <Text style={[styles.label, selected && styles.selectedLabel]}>{label}</Text>
    </Pressable>
  );
}

// 已選取和未選取的外框都保留相同的 2px 邊框空間，選取時版面不會移動。
const makeStyles = (colors) => StyleSheet.create({
  chip: {
    minHeight: sizes.tap,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.s16,
    borderRadius: radii.pill,
    borderWidth: sizes.stroke,
    borderColor: colors.recess,
    backgroundColor: colors.recess
  },
  selected: {
    borderColor: colors.accent,
    backgroundColor: colors.page
  },
  disabled: {
    opacity: 0.5
  },
  pressed: {
    opacity: 0.8
  },
  label: {
    ...typeScale.bodyDense,
    color: colors.text
  },
  // 選取時只換顏色，維持原字重。同字級的粗體較寬，切換字重會讓同一個換行排列中的相鄰選項移動。
  // 這就是實機曾回報點選客製化選項時文字跑位的原因。
  // 2px 邊框（見 docs/ui-style-guide.md 規則 2）是 App 統一的選取樣式，單靠它就能辨識已選取狀態。
  selectedLabel: {
    color: colors.accentInk
  }
});
