import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import * as Location from "expo-location";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import { ActivityFilterPanel } from "../components/ActivityFilterPanel";
import { Card } from "../components/Card";
import { MapFilterGlyph, MapStoreProgress, MapUserLocationDot } from "../components/MapOverlayParts";
import { PrimaryButton } from "../components/PrimaryButton";
import { useActivityMapFilters } from "../hooks/useActivityMapFilters";
import { useDevLocationConfig } from "../hooks/useDevLocationConfig";
import { mapCenter, mapDefaults, markerLabelSettleMs } from "../mock/mapConfig";
import { maxFontSizeMultiplier, radii, sizes, spacing, typeScale } from "../theme/tokens";
import { reportAppliedDevLocation } from "../utils/devLocationControl";
import { buildStoreMapStores, getStoreMapDestination, getStoreMarkerLabel } from "../utils/groupBuyActivityStores";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import { DARK_MAP_STYLE, LIGHT_MAP_STYLE } from "../theme/mapStyles";

// 使用預先產生的杯形標記圖片（mobile/scripts/generate-map-cup-pins.js），透過 Marker 的 `image` 屬性傳入。
// react-native-maps 原本會把自訂的子 View 擷取成點陣圖，部分 Android／Fabric 裝置不論怎麼設定 tracksViewChanges，
// 擷取結果都會是空白。靜態圖片不需要經過擷取。打包工具要求 require() 的路徑為靜態字串常值，因此不能依主題或選取狀態組合路徑。
const CUP_PIN_IMAGES = {
  light: { idle: require("../assets/mapPins/cupPin-light-idle.png"), selected: require("../assets/mapPins/cupPin-light-selected.png") },
  dark: { idle: require("../assets/mapPins/cupPin-dark-idle.png"), selected: require("../assets/mapPins/cupPin-dark-selected.png") }
};

export function LiveMapScreen({ navigation, appState, selectedAuthUserId }) {
  const styles = useThemedStyles(makeStyles);
  const { colors, isDark } = useTheme();
  const mapRef = useRef(null);
  const lastReportSignatureRef = useRef("");
  // 取得實際 GPS 定位後設為 true。每次頁籤重新取得焦點時都會執行此副作用。
  // 等待下一次定位期間會保留上次已知位置，避免跳回固定的備用座標。
  const hasRealFixRef = useRef(false);
  // Android／Fabric 有時會在第一次版面配置完成前擷取 tracksViewChanges={false} 標記的自訂內容，造成使用者位置圓點一直顯示空白。
  // 一開始先追蹤變更，讓原生層持續重新擷取，等 View 確實繪製後再停止追蹤。
  const [userDotTracked, setUserDotTracked] = useState(true);
  useEffect(() => {
    setUserDotTracked(true);
    const timer = setTimeout(() => setUserDotTracked(false), 500);
    return () => clearTimeout(timer);
  }, [isDark]);
  const zoom = mapDefaults.zoom;
  // 門市名稱標籤使用絕對定位的普通 View 疊在地圖上。react-native-maps 的自訂 Marker 子內容在 Android 新架構下可能無法正常顯示。
  // 此專案升級至 Expo SDK 57 時也遇到相關的地圖空白問題，見 PROGRESS.md 2026-08-19。
  // 位置由 mapRef.pointForCoordinate() 取得。下方一般的覆蓋按鈕也透過畫面配置間接使用同一個投影 API。
  const [markerLabelPositions, setMarkerLabelPositions] = useState({});
  // 地圖視角移動時為 true。標籤是依投影座標放置的普通 View，拖曳地圖時可能落在圖釘後面。
  // Google 的標籤由地圖引擎直接繪製，會跟著地圖移動；我們的標籤則可能落後。
  // 因此移動期間先隱藏標籤，等視角靜止後再於新位置顯示（與網頁預覽相同）。
  const [isMapMoving, setIsMapMoving] = useState(false);
  const settleTimerRef = useRef(null);
  const [selectedStoreId, setSelectedStoreId] = useState(null);
  const [filteredOutStoreName, setFilteredOutStoreName] = useState(null);
  const [locationPermission, setLocationPermission] = useState("not_required");
  const [userPosition, setUserPosition] = useState({
    latitude: mapCenter.latitude,
    longitude: mapCenter.longitude
  });
  const { config, enabled: devControlEnabled } = useDevLocationConfig(selectedAuthUserId);
  // 開發版維持原本的主控台設定，其他環境一律嘗試取得裝置的實際位置。
  // Android／iOS 都會先顯示系統的定位權限提示，因此不需要額外的 App 內說明畫面。
  // 若使用者拒絕，下方由 locationPermission 控制的橫幅會引導使用者開啟權限。
  const effectiveLocationMode = devControlEnabled ? config.locationMode : "live";
  const mapStores = useMemo(
    () => buildStoreMapStores(appState?.stores, appState?.groupBuyActivities),
    [appState?.stores, appState?.groupBuyActivities]
  );
  const {
    filters,
    visibleMapStores,
    visibleStoreIds,
    filterPanelVisible,
    openFilterPanel,
    closeFilterPanel,
    applyFilters
  } = useActivityMapFilters(mapStores, userPosition);
  const selectedStore = mapStores.find((store) => store.id === selectedStoreId);
  const hasRealLocation = effectiveLocationMode === "live" && locationPermission === "granted";
  const locationName = hasRealLocation ? "手機即時位置" : config.fixedLocation.name;

  useEffect(() => {
    if (selectedStoreId && !visibleStoreIds.has(selectedStoreId)) {
      setFilteredOutStoreName(mapStores.find((store) => store.id === selectedStoreId)?.name ?? null);
      setSelectedStoreId(null);
    }
  }, [visibleStoreIds, selectedStoreId, mapStores]);

  // 使用 useFocusEffect。react-navigation 會讓所有頁籤維持掛載，普通 useEffect 一旦啟動 GPS 監聽，即使頁籤切到背景也會持續運作。
  // 舊導覽器切換頁籤會卸載畫面，所以沒有這項耗電問題。這裡在取得焦點時重新設定，每次失去焦點便取消訂閱，確保只有地圖顯示時才監聽。
  useFocusEffect(
    useCallback(() => {
    let active = true;
    let locationSubscription = null;
    const fallbackPosition = {
      latitude: config.fixedLocation.latitude,
      longitude: config.fixedLocation.longitude
    };

    const reportApplied = (permission) => {
      if (!devControlEnabled || !selectedAuthUserId) return;
      const signature = `${selectedAuthUserId}:${config.version}:${permission}`;
      if (lastReportSignatureRef.current === signature) return;
      lastReportSignatureRef.current = signature;
      reportAppliedDevLocation({
        userId: selectedAuthUserId,
        config,
        locationPermission: permission
      }).catch(() => {});
    };

    async function applyLocationConfig() {
      if (effectiveLocationMode !== "live" || !hasRealFixRef.current) {
        hasRealFixRef.current = false;
        setUserPosition(fallbackPosition);
      }
      if (effectiveLocationMode !== "live") {
        setLocationPermission("not_required");
        reportApplied("not_required");
        return;
      }

      setLocationPermission((current) => (current === "granted" ? current : "requesting"));
      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (!active) return;
        if (permission.status !== "granted") {
          hasRealFixRef.current = false;
          setUserPosition(fallbackPosition);
          setLocationPermission("denied");
          reportApplied("denied");
          return;
        }

        const currentPosition = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (!active) return;
        setUserPosition({ latitude: currentPosition.coords.latitude, longitude: currentPosition.coords.longitude });
        hasRealFixRef.current = true;
        setLocationPermission("granted");
        reportApplied("granted");

        locationSubscription = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.Balanced, distanceInterval: 5, timeInterval: 3000 },
          (nextPosition) => {
            if (!active) return;
            setUserPosition({ latitude: nextPosition.coords.latitude, longitude: nextPosition.coords.longitude });
          }
        );
        if (!active) locationSubscription.remove();
      } catch {
        if (!active) return;
        setLocationPermission("error");
        reportApplied("error");
      }
    }

    applyLocationConfig();
    return () => {
      active = false;
      locationSubscription?.remove();
    };
    }, [
      config.fixedLocation.latitude,
      config.fixedLocation.longitude,
      config.version,
      devControlEnabled,
      effectiveLocationMode,
      selectedAuthUserId
    ])
  );

  const recenterOnUser = () => {
    mapRef.current?.animateCamera({ center: userPosition, zoom }, { duration: 350 });
  };

  useEffect(() => {
    recenterOnUser();
  }, [userPosition, zoom]);

  const recomputeMarkerLabelPositions = async () => {
    if (!mapRef.current) return;
    const results = await Promise.all(
      visibleMapStores.map((store) => (
        mapRef.current
          .pointForCoordinate({ latitude: store.latitude, longitude: store.longitude })
          .then((point) => [store.id, point])
          .catch(() => null)
      ))
    );
    const next = {};
    for (const result of results) {
      if (!result) continue;
      const [storeId, point] = result;
      next[storeId] = point;
    }
    setMarkerLabelPositions(next);
  };

  const showLabelsAtSettledPositions = async () => {
    clearTimeout(settleTimerRef.current);
    await recomputeMarkerLabelPositions();
    setIsMapMoving(false);
  };

  // 開始移動和每次視角持續更新時都會呼叫。計時器用於處理手勢已開始但地圖範圍從未變動的情況。
  // Android 此時會略過 onRegionChangeComplete，缺少計時器會讓標籤一直隱藏。
  // 每次更新都會重設計時器，所以要等視角靜止一小段時間後才會觸發。
  const hideLabelsWhileMoving = () => {
    setIsMapMoving(true);
    clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(showLabelsAtSettledPositions, markerLabelSettleMs);
  };

  useEffect(() => () => clearTimeout(settleTimerRef.current), []);

  // 可見門市變動，或平移、縮放及重新置中後視角靜止時，重新投影標籤。
  // animateCamera（recenterOnUser）也會觸發 onRegionChangeComplete，因此無需另外監聽 userPosition。
  useEffect(() => {
    recomputeMarkerLabelPositions();
  }, [visibleMapStores]);

  const openSelectedStore = () => {
    if (!selectedStore) return;
    const destination = getStoreMapDestination(selectedStore);
    navigation.push(destination.name, destination.params);
  };

  return (
    <View style={styles.screen}>
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={StyleSheet.absoluteFillObject}
        initialCamera={{
          center: mapCenter,
          pitch: 0,
          heading: 0,
          altitude: 0,
          zoom
        }}
        rotateEnabled={false}
        pitchEnabled={false}
        showsCompass={false}
        toolbarEnabled={false}
        mapType="standard"
        customMapStyle={isDark ? DARK_MAP_STYLE : LIGHT_MAP_STYLE}
        onPress={(event) => {
          if (event?.nativeEvent?.action && event.nativeEvent.action !== "press") return;
          setSelectedStoreId(null);
          setFilteredOutStoreName(null);
        }}
        onMapReady={recomputeMarkerLabelPositions}
        onRegionChangeStart={hideLabelsWhileMoving}
        onRegionChange={hideLabelsWhileMoving}
        onRegionChangeComplete={showLabelsAtSettledPositions}
      >
        <Marker
          key={`user-location-${isDark ? "dark" : "light"}`}
          coordinate={userPosition}
          title={locationName}
          description={effectiveLocationMode === "live" ? "顧客即時 GPS；失敗時使用固定備援位置" : "控制台指定的顧客固定位置"}
          anchor={{ x: 0.5, y: 0.5 }}
          tracksViewChanges={userDotTracked}
        >
          <MapUserLocationDot />
        </Marker>
        {visibleMapStores.map((store) => {
          const hasRecruitingGroupBuyActivity = store.hasRecruitingGroupBuyActivity;
          // 杯形圖釘用來提示有活動可參加的門市。沒有招募中活動的門市沒有杯形圖案，因此不顯示圖釘。
          if (!hasRecruitingGroupBuyActivity) return null;
          const isSelected = selectedStoreId === store.id;
          const theme = isDark ? "dark" : "light";
          return (
            <Marker
              // 主題或選取狀態改變並影響圖示時，重新掛載。
              key={`${store.id}-${theme}-${isSelected ? "selected" : "idle"}`}
              coordinate={{ latitude: store.latitude, longitude: store.longitude }}
              title={getStoreMarkerLabel(store)}
              description="有招募中的團購"
              onPress={() => {
                setFilteredOutStoreName(null);
                setSelectedStoreId(store.id);
              }}
              anchor={{ x: 0.5, y: 1 }}
              stopPropagation
              // 預先產生的杯形圖釘圖片，避開 react-native-maps 在 Android 上擷取自訂標記內容時的不穩定狀況。
              image={CUP_PIN_IMAGES[theme][isSelected ? "selected" : "idle"]}
            />
          );
        })}
      </MapView>

      {!isMapMoving && visibleMapStores.map((store) => {
        const point = markerLabelPositions[store.id];
        if (!point) return null;
        return (
          <View
            key={`label-${store.id}`}
            pointerEvents="box-none"
            style={[styles.markerLabel, {
              left: point.x,
              // 招募中門市的圖釘尖端就在 point.y（錨點 y=1），標籤放在下方並留一小段間距即可。
              // 未招募的門市目前沒有圖釘，因此標籤直接對準座標中央，避免在空白處下方空留一個圖釘的高度。
              top: store.hasRecruitingGroupBuyActivity
                ? point.y + spacing.s4
                : point.y - typeScale.label.lineHeight / 2 - spacing.s4
            }]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`查看${store.name}`}
              onPress={() => {
                setFilteredOutStoreName(null);
                setSelectedStoreId(store.id);
              }}
              style={[styles.markerLabelPill, store.hasRecruitingGroupBuyActivity && styles.markerLabelPillActive]}
            >
              <View style={[styles.markerDot, store.hasRecruitingGroupBuyActivity ? styles.markerDotActive : styles.markerDotIdle]} />
              <Text maxFontSizeMultiplier={maxFontSizeMultiplier} numberOfLines={1} style={styles.markerLabelText}>
                {store.name}
              </Text>
            </Pressable>
          </View>
        );
      })}

      {/* 控制項與卡片共用底部直欄，因此卡片變高時會把控制項往上推，避免遮住它們。
         box-none 讓使用者仍可在這些元素周圍拖曳地圖。 */}
      <View pointerEvents="box-none" style={styles.overlay}>
        <View pointerEvents="box-none" style={styles.controls}>
          <Pressable
            accessibilityRole="button"
            onPress={openFilterPanel}
            style={({ pressed }) => [styles.filterButton, pressed && styles.pressed]}
          >
            <MapFilterGlyph />
            <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.filterButtonText}>篩選</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="回到目前位置"
            onPress={recenterOnUser}
            style={({ pressed }) => [styles.recenterButton, pressed && styles.pressed]}
          >
            <Ionicons name="locate" size={24} color={colors.accentInk} />
          </Pressable>
        </View>

        {!devControlEnabled && locationPermission === "denied" ? (
          <Card compact style={styles.floatingCard}>
            <Text style={styles.cardTitle}>請開啟定位權限</Text>
            <Text style={styles.cardBody}>
              開啟定位後，地圖會顯示你目前的位置，才能使用距離篩選找到附近的店家。目前顯示的是預設位置。
            </Text>
            <View style={styles.cardActions}>
              <PrimaryButton label="前往設定開啟" onPress={() => Linking.openSettings()} />
            </View>
          </Card>
        ) : null}

        {!selectedStore && filteredOutStoreName ? (
          <Card compact style={styles.storeCard}>
            <View style={styles.storeInfo}>
              <Text style={styles.cardBody}>
                {filteredOutStoreName} 已不符合目前的篩選條件，卡片已自動關閉。
              </Text>
            </View>
            <PrimaryButton label="知道了" onPress={() => setFilteredOutStoreName(null)} />
          </Card>
        ) : null}

        {selectedStore ? (
          <Card compact style={styles.storeCard}>
            <View style={styles.storeInfo}>
              <Text style={styles.storeName}>{selectedStore.name}</Text>
              <Text style={styles.storeMeta} numberOfLines={1}>{selectedStore.address || "地址未提供"}</Text>
              <MapStoreProgress active={selectedStore.hasRecruitingGroupBuyActivity} progressText={selectedStore.progressText} />
            </View>
            <PrimaryButton
              label={selectedStore.joinableGroupBuyActivities.length > 1
                ? "活動列表"
                : selectedStore.hasRecruitingGroupBuyActivity ? "查看活動" : "查看菜單"}
              onPress={openSelectedStore}
            />
          </Card>
        ) : null}
      </View>

      <ActivityFilterPanel
        visible={filterPanelVisible}
        filters={filters}
        onApply={applyFilters}
        onClose={closeFilterPanel}
        hasLocation={hasRealLocation}
        onOpenLocationSettings={!devControlEnabled ? () => Linking.openSettings() : null}
      />
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  screen: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: colors.recess
  },
  markerLabel: {
    position: "absolute",
    width: 220,
    marginLeft: -110,
    alignItems: "center"
  },
  markerLabelPill: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s4,
    borderRadius: radii.pill,
    backgroundColor: colors.page,
    paddingHorizontal: spacing.s8,
    paddingVertical: spacing.s4
  },
  markerLabelPillActive: {
    borderWidth: sizes.stroke,
    borderColor: colors.progress,
    backgroundColor: colors.progressTrack
  },
  markerLabelText: {
    flexShrink: 1,
    ...typeScale.label,
    color: colors.text
  },
  // 黃色底色與活動進度條相同，標籤文字會說明狀態。
  markerDot: {
    width: spacing.s12,
    height: spacing.s12,
    borderRadius: radii.pill,
    borderWidth: sizes.stroke,
    backgroundColor: colors.page
  },
  markerDotActive: { borderColor: colors.progress, backgroundColor: colors.progress },
  markerDotIdle: { borderColor: colors.textSecondary },
  // 底部位移讓地圖的來源標示列在控制項和卡片下方保持可見。
  overlay: {
    position: "absolute",
    left: spacing.s16,
    right: spacing.s16,
    bottom: spacing.s32 + spacing.s12,
    gap: spacing.s12
  },
  // column-reverse 讓重新置中按鈕在篩選按鈕上方，原始碼順序仍為先篩選再重新置中，螢幕閱讀器會依此順序朗讀。
  controls: {
    alignSelf: "flex-end",
    alignItems: "flex-end",
    flexDirection: "column-reverse",
    gap: spacing.s12
  },
  filterButton: {
    minWidth: sizes.tap,
    minHeight: sizes.tap,
    flexDirection: "row",
    gap: spacing.s8,
    borderRadius: radii.pill,
    borderWidth: sizes.stroke,
    borderColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.page,
    paddingHorizontal: spacing.s16
  },
  filterButtonText: {
    ...typeScale.button,
    color: colors.accentInk
  },
  pressed: {
    opacity: 0.8
  },
  recenterButton: {
    minWidth: sizes.tap,
    minHeight: sizes.tap,
    borderRadius: radii.pill,
    borderWidth: sizes.stroke,
    borderColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.page
  },
  // 卡片浮在地圖上方，且 2px 邊框很淡，因此保留 Android elevation。
  floatingCard: {
    gap: spacing.s8,
    elevation: 6
  },
  storeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s12,
    elevation: 6
  },
  storeInfo: {
    flex: 1,
    minWidth: 0,
    gap: spacing.s4
  },
  storeName: {
    ...typeScale.button,
    color: colors.text
  },
  storeMeta: {
    ...typeScale.caption,
    color: colors.textSecondary
  },
  cardTitle: {
    ...typeScale.button,
    color: colors.text
  },
  cardBody: {
    ...typeScale.bodyDense,
    color: colors.text
  },
  cardActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.s8
  }
});
