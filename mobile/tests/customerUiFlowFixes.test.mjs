// 從原始碼驗證顧客個人資料載入與購物車導覽的行為約定。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function importSource(relativePath) {
  const source = await readFile(new URL(relativePath, import.meta.url), "utf8");
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

test("saved public profile is merged before the customer home renders", async () => {
  const { loadCurrentUserProfile } = await importSource("../src/utils/userProfileHydration.js");
  const accountUser = { id: "user-1", displayName: "Google 名稱", email: "member@example.com" };
  const result = await loadCurrentUserProfile(accountUser, async () => ({
    displayAlias: "自訂暱稱",
    avatarKey: "mango_smoothie"
  }));

  assert.deepEqual(result, {
    ...accountUser,
    displayAlias: "自訂暱稱",
    avatarKey: "mango_smoothie"
  });
  assert.equal(
    await loadCurrentUserProfile(accountUser, async () => { throw new Error("offline"); }),
    accountUser
  );
});

test("fresh login and restored session hydrate the same shared profile before selectRole", async () => {
  const roleSelectSource = await readFile(new URL("../src/screens/RoleSelectScreen.jsx", import.meta.url), "utf8");
  const providerSource = await readFile(new URL("../src/state/AppStateProvider.jsx", import.meta.url), "utf8");

  assert.match(roleSelectSource, /await loadCurrentUserProfile\(backendResult\.user, getProfile\)/);
  assert.match(roleSelectSource, /selectRole\(route\.role, route\.params, userProfile\)/);
  assert.match(providerSource, /await loadCurrentUserProfile\(user, getProfile\)/);
  assert.match(providerSource, /selectRole\(route\.role, route\.params, userProfile\)/);
});

test("adding a normal cart item returns to the same menu and has a repeat-tap guard", async () => {
  const source = await readFile(new URL("../src/screens/DrinkSelectionScreen.jsx", import.meta.url), "utf8");
  const normalAddStart = source.lastIndexOf("actions.addToCart({");
  const normalAddEnd = source.indexOf("            }}", normalAddStart);
  const normalAddSource = source.slice(normalAddStart, normalAddEnd);

  assert.match(source, /addToCartLockRef\.current/);
  assert.match(normalAddSource, /setSubmitted\(true\);/);
  assert.match(normalAddSource, /returnToMenu\(\);/);
});

test("returning from drink customization restores the original menu position", async () => {
  const screenSource = await readFile(new URL("../src/screens/DrinkSelectionScreen.jsx", import.meta.url), "utf8");
  const mobileScreenSource = await readFile(new URL("../src/components/MobileScreen.jsx", import.meta.url), "utf8");

  assert.match(screenSource, /menuScrollOffsetRef/);
  assert.match(screenSource, /returnToMenu/);
  assert.match(screenSource, /scrollTo\(\{ y: menuScrollOffsetRef\.current, animated: false \}\)/);
  assert.doesNotMatch(screenSource, /scrollToEnd/);
  assert.match(mobileScreenSource, /onScroll=\{onScroll\}/);
});

test("payment route resolves only its requested customer order and rejects empty payment context", async () => {
  const { findRequestedPaymentContext, isPayableOrderContext } = await importSource(
    "../src/utils/paymentEntryGuards.js"
  );
  const orders = [
    { id: "order-1", customerId: "customer-1", items: [{ quantity: 1, subtotal: 70 }] },
    { id: "order-2", customerId: "customer-1", items: [{ quantity: 1, subtotal: 80 }] }
  ];
  const paymentAuthorizations = [
    { orderId: "order-1", originalAmount: 70 },
    { orderId: "order-2", originalAmount: 80 }
  ];

  assert.deepEqual(findRequestedPaymentContext({
    orders,
    paymentAuthorizations,
    selectedCustomerId: "customer-1",
    orderId: "missing-order"
  }), { order: null, payment: null });
  const exact = findRequestedPaymentContext({
    orders,
    paymentAuthorizations,
    selectedCustomerId: "customer-1",
    orderId: "order-2"
  });
  assert.equal(exact.order.id, "order-2");
  assert.equal(exact.payment.orderId, "order-2");
  assert.equal(isPayableOrderContext(exact), true);
  assert.equal(isPayableOrderContext({
    order: { id: "order-empty", items: [] },
    payment: { orderId: "order-empty", originalAmount: 0 }
  }), false);
});

test("empty cart stays on the cart screen and the payment screen uses the strict route guard", async () => {
  const cartSource = await readFile(new URL("../src/screens/CartScreen.jsx", import.meta.url), "utf8");
  const paymentSource = await readFile(new URL("../src/screens/PaymentAuthorizationScreen.jsx", import.meta.url), "utf8");
  const emptyGuardStart = cartSource.indexOf("if (cartItems.length === 0) {");
  const emptyGuardEnd = cartSource.indexOf("          }", emptyGuardStart);
  const emptyGuard = cartSource.slice(emptyGuardStart, emptyGuardEnd);

  assert.match(cartSource, /disabled=\{[^}]*cartItems\.length === 0[^}]*\}/s);
  assert.match(emptyGuard, /setSubmitError\("購物車目前沒有商品，請先加入飲品。"\)/);
  assert.doesNotMatch(emptyGuard, /navigation\.(?:push|navigate)/);
  assert.match(paymentSource, /findRequestedPaymentContext\(/);
  assert.match(paymentSource, /isPayableOrderContext\(/);
  assert.doesNotMatch(paymentSource, /\?\? appState\.paymentAuthorizations\.find/);
});
