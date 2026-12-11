import { Dimensions, Easing } from "react-native";

// 使用 @react-navigation/bottom-tabs 內建的 sceneStyleInterpolator 實作頁籤之間的左右滑動。
// `progress` 從 -1（目前頁籤在焦點頁籤左側）變到 0（取得焦點），再到 1（在右側）。
// react-navigation 在原生執行緒上執行動畫，省去 Animated.timing／useNativeDriver 的接線。
// react-native-screens 會讓造訪過的頁籤維持掛載，因此不必處理重新掛載的成本。滑動方向依各頁籤在 Tab.Navigator 的註冊順序，也就是 <Tab.Screen> 的排列順序。
// bottom-tabs 只有在頁籤選項含有 `animation` 或 `transitionSpec` 時才會執行 sceneStyleInterpolator。
// 兩者都沒有時，預設規格為 0ms 的 "none"，插值器會被忽略，因此必須一併設定。沿用原本的 220ms 緩出滑動動畫。
function tabSlideInterpolator({ current: { progress } }) {
  const width = Dimensions.get("window").width;
  return {
    sceneStyle: {
      transform: [
        {
          translateX: progress.interpolate({
            inputRange: [-1, 0, 1],
            outputRange: [-width, 0, width]
          })
        }
      ]
    }
  };
}

export const tabSlideOptions = {
  sceneStyleInterpolator: tabSlideInterpolator,
  transitionSpec: {
    animation: "timing",
    config: { duration: 220, easing: Easing.out(Easing.cubic) }
  }
};
