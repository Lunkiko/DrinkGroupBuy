import { ScrollView, StyleSheet } from "react-native";
import { spacing } from "../theme/tokens";
import { RADIUS_OPTIONS } from "../utils/groupBuyActivityMapFilters";
import { ChoiceChip } from "./ChoiceChip";

// 以單列的單選按鈕顯示全部六種距離，點一下即可切換篩選條件，也不會因展開選單將清單推離可視區域。
// 按鈕總寬度超過螢幕時可橫向捲動。負外距與畫面的 s20 側邊內距等大，讓整列延伸到螢幕邊緣，
// 按鈕會從螢幕邊緣滑出，避免在內距處被裁切。
export function DistanceRadiusFilter({ value = null, onChange, options = RADIUS_OPTIONS }) {
  return (
    <ScrollView
      accessibilityLabel="距離篩選"
      contentContainerStyle={styles.row}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.scroller}
    >
      {options.map((option) => (
        <ChoiceChip
          key={option.label}
          label={option.label}
          onPress={() => onChange(option.value)}
          role="radio"
          selected={option.value === value}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroller: {
    marginHorizontal: -spacing.s20
  },
  row: {
    gap: spacing.s8,
    paddingHorizontal: spacing.s20
  }
});
