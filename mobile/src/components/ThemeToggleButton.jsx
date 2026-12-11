import { useRef } from "react";
import { Animated, Easing, Pressable, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { sizes } from "../theme/tokens";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import { SWITCHING_ENABLED } from "../theme/themeSwitchConfig";

const ICON_SIZE = 22;

// 圓形的淺色／深色模式切換按鈕。淺色主題顯示太陽，深色主題顯示月亮。
// 點按時圖示旋轉半圈，整個畫面會淡入另一個主題（見 ThemeProvider.toggleMode）。
export function ThemeToggleButton() {
  const styles = useThemedStyles(makeStyles);
  if (!SWITCHING_ENABLED) return null;
  const { isDark, toggleMode, colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const spin = useRef(new Animated.Value(0)).current;

  function handlePress() {
    // 前一次切換仍在進行淡入淡出時，忽略這次點按，也不旋轉圖示。
    if (!toggleMode() || reduceMotion) return;
    spin.setValue(0);
    Animated.timing(spin, {
      toValue: 1,
      duration: 440,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true
    }).start();
  }

  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "180deg"] });

  return (
    <Pressable
      accessibilityLabel={isDark ? "切換為淺色模式" : "切換為深色模式"}
      accessibilityRole="button"
      onPress={handlePress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Animated.View style={{ transform: [{ rotate }] }}>
        <Ionicons name={isDark ? "moon-outline" : "sunny-outline"} size={ICON_SIZE} color={colors.accentInk} />
      </Animated.View>
    </Pressable>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  button: {
    width: sizes.tap,
    height: sizes.tap,
    borderRadius: sizes.tap / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.recess
  },
  pressed: {
    opacity: 0.75
  }
});
