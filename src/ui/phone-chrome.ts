/** Major Study가 앞에 있는 동안 붙인다. styles.css 8절이 웹으로 그린 하단 막대를 숨긴다. */
const NAVBAR_HIDDEN = "mia-phone-navbar-hidden";
/** 아래 앱 클래스를 플러그인이 붙였다는 표시. 앱이 스스로 붙인 것은 지우지 않으려고 따로 둔다. */
const NATIVE_BARS_HIDDEN = "mia-native-bars-hidden";
/** Obsidian 1.16부터 휴대폰 버튼을 화면 위에 따로 그릴 때 앱이 붙이는 클래스 */
const APP_NATIVE_BARS = "has-native-chrome";
/** 앱이 자동 전체 화면에서 막대를 숨길 때 쓰는 클래스. 따로 그린 버튼은 CSS가 닿지 않아 이것으로만 숨는다. */
const APP_BARS_HIDDEN = "is-hidden-nav";

/**
 * 휴대폰에서 Obsidian 막대·버튼을 숨기거나 되돌린다. 사이드바가 열려 있으면 닫기 버튼이 필요하므로 앱 버튼은 그대로 둔다.
 * body 클래스 변화를 지켜보는 쪽에서 다시 부르므로, 바뀔 것이 없으면 속성을 쓰지 않는 toggle(이름, 값)만 쓴다.
 */
export function syncPhoneChrome(body: HTMLElement, active: boolean, sidebarOpen: boolean): void {
  const { classList } = body;
  classList.toggle(NAVBAR_HIDDEN, active);
  const hideNative = active && !sidebarOpen && classList.contains(APP_NATIVE_BARS);
  if (!hideNative && !classList.contains(NATIVE_BARS_HIDDEN)) return;
  classList.toggle(NATIVE_BARS_HIDDEN, hideNative);
  classList.toggle(APP_BARS_HIDDEN, hideNative);
}
