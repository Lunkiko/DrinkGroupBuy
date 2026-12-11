export async function loadCurrentUserProfile(user, fetchProfile) {
  if (!user || typeof fetchProfile !== "function") return user;

  try {
    const profile = await fetchProfile();
    return {
      ...user,
      displayAlias: profile?.displayAlias ?? user.displayAlias ?? null,
      avatarKey: profile?.avatarKey ?? user.avatarKey ?? null
    };
  } catch {
    // 無法取得個人資料時，仍須讓有效的登入成功。畫面會以帳號名稱作為備用值，ProfileScreen 仍提供明確的重試操作。
    return user;
  }
}
