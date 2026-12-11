import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { colors as lightColors, darkColors, darkTones, tones as lightTones } from "./tokens";
import { loadThemeMode, saveThemeMode } from "./themePreference";
import { SWITCHING_ENABLED } from "./themeSwitchConfig";

const THEMES = {
  light: { colors: lightColors, tones: lightTones, isDark: false },
  dark: { colors: darkColors, tones: darkTones, isDark: true }
};

const FADE_IN_MS = 180;
const FADE_OUT_MS = 260;
// 動畫回呼未觸發時，例如 App 在淡入淡出途中切到背景或動畫中斷，經過這段時間仍會移除阻擋觸控的圖層。
const FADE_SAFETY_MS = FADE_IN_MS + FADE_OUT_MS + 1500;
// 繪製第一個畫面前，從手機的金鑰儲存區讀取已儲存的選擇。讀取太久或一直沒有回應時，停止等待並顯示預設的淺色主題，避免留下空白畫面。
const LOAD_TIMEOUT_MS = 1500;

const ThemeContext = createContext({ ...THEMES.light, mode: "light", toggleMode: () => false });

// 畫面從這裡讀取顏色，讓 App 執行期間可以即時切換主題。全新安裝一律以淺色模式啟動，不會自動跟隨手機的系統淺色或深色設定。
// 使用者點按切換後會儲存選擇，往後每次啟動都優先使用該選擇。
export function ThemeProvider({ children }) {
  const reduceMotion = useReduceMotion();
  const [mode, setMode] = useState("light");
  const [ready, setReady] = useState(false);
  const [fadeColor, setFadeColor] = useState(null);
  const fadeOpacity = useRef(new Animated.Value(0)).current;
  const fadingRef = useRef(false);
  const mountedRef = useRef(true);
  const safetyTimerRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(safetyTimerRef.current);
      fadeOpacity.stopAnimation();
    };
  }, [fadeOpacity]);

  useEffect(() => {
    let active = true;
    const timeoutId = setTimeout(() => {
      if (active) setReady(true);
    }, LOAD_TIMEOUT_MS);
    loadThemeMode().then((saved) => {
      if (!active) return;
      // 停用切換後，介面沒有切回淺色模式的入口，因此不得沿用停用前儲存的深色偏好，避免使用者無法切回淺色模式。
      if (saved && SWITCHING_ENABLED) {
        setMode(saved);
      }
      setReady(true);
    });
    return () => {
      active = false;
      clearTimeout(timeoutId);
    };
  }, []);

  const finishFade = useCallback(() => {
    clearTimeout(safetyTimerRef.current);
    fadeOpacity.setValue(0);
    fadingRef.current = false;
    if (mountedRef.current) setFadeColor(null);
  }, [fadeOpacity]);

  // 用整個畫面的淡入淡出呈現色彩漸變，無需每一影格都重新設定所有元件的顏色。
  // 先把新頁面底色的全螢幕圖層淡入舊畫面上方，切換底下的主題，再把圖層淡出以顯示新主題。
  // 兩段動畫都在原生執行緒執行，以維持流暢。若系統開啟「移除動畫」，就立即切換主題。切換進行中會回傳 false 並忽略點按。
  const toggleMode = useCallback(() => {
    if (fadingRef.current) return false;
    const nextMode = mode === "dark" ? "light" : "dark";
    saveThemeMode(nextMode);
    if (reduceMotion) {
      setMode(nextMode);
      return true;
    }

    fadingRef.current = true;
    setFadeColor(THEMES[nextMode].colors.page);
    safetyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setMode(nextMode);
      finishFade();
    }, FADE_SAFETY_MS);
    Animated.timing(fadeOpacity, {
      toValue: 1,
      duration: FADE_IN_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true
    }).start(({ finished }) => {
      if (mountedRef.current) setMode(nextMode);
      if (!finished) {
        finishFade();
        return;
      }
      // 等待兩個影格，讓圖層淡出前，下方的新主題已完成繪製。
      requestAnimationFrame(() => requestAnimationFrame(() => {
        Animated.timing(fadeOpacity, {
          toValue: 0,
          duration: FADE_OUT_MS,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true
        }).start(finishFade);
      }));
    });
    return true;
  }, [mode, reduceMotion, fadeOpacity, finishFade]);

  const value = useMemo(() => ({ ...THEMES[mode], mode, toggleMode }), [mode, toggleMode]);

  if (!ready) {
    return <View style={[styles.root, { backgroundColor: THEMES[mode].colors.page }]} />;
  }

  return (
    <ThemeContext.Provider value={value}>
      <View style={styles.root}>
        {children}
        {fadeColor ? (
          <Animated.View
            pointerEvents="auto"
            style={[StyleSheet.absoluteFill, { backgroundColor: fadeColor, opacity: fadeOpacity }]}
          />
        ) : null}
      </View>
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

// 畫面用 `makeStyles = (colors, tones) => StyleSheet.create({...})` 宣告樣式，
// 並呼叫 `const styles = useThemedStyles(makeStyles)`，
// 只在主題變更時重建樣式。`makeStyles` 必須是模組層級的函式，內嵌箭頭函式會在每次渲染時重建樣式。
export function useThemedStyles(makeStyles) {
  const { colors, tones } = useTheme();
  return useMemo(() => makeStyles(colors, tones), [makeStyles, colors, tones]);
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  }
});
