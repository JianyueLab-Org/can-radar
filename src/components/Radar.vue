<script setup lang="ts">
/**
 * 雷达页的外壳。
 *
 * 版式照 vatsim-radar：**地图占满整块内容区**，其余一切浮在它上面 —— 左上是状态
 * 条，左下是一列控件，右边是一摞卡片。原来的版式是三栏（详情 | 地图 | 列表），
 * 两侧一开，地图就只剩中间一条；在一台 1366 的笔记本上那条比手机还窄。
 *
 * 浮层的代价是它会挡住底下的地图，所以有三件事是配套的：卡片列是
 * `pointer-events: none`、只有卡片本身接事件，中间那块地图始终可拖；卡片可以逐张
 * 折叠成一条标题；列本身可以整个收起来。
 *
 * 状态（选中了谁、筛选、设置、视口）仍然全部在这里，卡片只是显示 —— 这一点没
 * 变，改的只是它们被摆在哪儿。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import RadarMap from "@/components/RadarMap.vue";
import RadarDetails from "@/components/RadarDetails.vue";
import RadarAirport from "@/components/RadarAirport.vue";
import RadarTraffic from "@/components/RadarTraffic.vue";
import RadarActivities from "@/components/RadarActivities.vue";
import RadarBookings from "@/components/RadarBookings.vue";
import VrButton from "@/components/vr/VrButton.vue";
import VrBubble from "@/components/vr/VrBubble.vue";
import { Icon } from "@jianyuelab-org/can-ui";
import { getFacilityName } from "@/lib/facilities";
import { AREA_COLORS, altitudeLegend, facilityColor } from "@/lib/radar";
import { createTranslator } from "@/lib/i18n";
import { myFlightKey, type Member } from "@/lib/member";
import {
  OCEANIC_REFRESH_MS,
  canSeeOceanic,
  fetchOceanic,
  type OceanicFeature,
} from "@/lib/oceanic";
import { DATAFEED_URL, type ApiData, type Pilot } from "@/lib/radarTypes";
import { fetchActivityBoard, type ActivityBoard } from "@/lib/schedule";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  readView,
  saveSettings,
  writeView,
  type RadarSettings,
} from "@/lib/radarState";
import {
  EMPTY_FILTER,
  activeAirports,
  matchesFilter,
  type TrafficFilter,
} from "@/lib/radarFilter";

const props = defineProps<{
  messages: Record<string, unknown>;
  /**
   * 看这张图的人，没登录时是 null。
   *
   * 服务端渲染时就读好了（见 `src/server/session.ts`），所以第一帧就是对的。
   * 这个岛屿只用它的 `username` —— 那是 CAN ID，也正是数据源里每架飞机的
   * `cid`，「我的飞机」全部依据就是这一个等号。
   */
  member: Member | null;
  /**
   * 主站的地址。
   *
   * 活动卡和活动席位那一行要链到主站的 `/activities/<id>` —— 这里是另一个源，
   * 写 `href="/activities/3"` 会打在 radar.ceruleanavi.net 上然后 404（AGENTS
   * 第 4 条，跨源的链接一律拼主站的绝对地址）。
   */
  siteOrigin: string;
}>();
const t = createTranslator(props.messages);

const data = ref<ApiData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const lastUpdate = ref<Date | null>(null);
const theme = ref<"dark" | "light">("light");

/** 右边那一摞卡片开着还是收着。手机上默认收着 —— 一进来先看地图。 */
const railOpen = ref(true);
/** 交通那张卡自己的折叠状态，和整列的开关是两件事。 */
const trafficCollapsed = ref(false);
/** 预约那张卡同理。默认展开 —— 板子多半只有几行，收着就等于没有这张卡。 */
const bookingsCollapsed = ref(false);
/** 活动那张卡同理。 */
const activitiesCollapsed = ref(false);
const activeTab = ref<"controllers" | "pilots">("controllers");
/* 筛选是一个对象而不是一个字符串：文字框只是它的一项，另外三项（高度层、起降
 * 机场）是下拉。**四项一起作用到列表和地图**，见 mapPilots。 */
const filter = ref<TrafficFilter>({ ...EMPTY_FILTER });

/** 这个人的偏好，跟着浏览器走。挂载后才读 —— SSR 时没有 localStorage。 */
const settings = ref<RadarSettings>({ ...DEFAULT_SETTINGS });
const settingsOpen = ref(false);

/** 从 URL 带进来的初始视图，只在挂载时读一次。 */
const initialView = ref(readView(""));

/* ------------------------------------------------------------------ *
 * 活动板
 *
 * 一份数据两个读者：活动卡画未来的活动，预约卡里「活动席位」那一段画它们已经有
 * 人预约的席位。所以取数在这里，而不是两张卡各取一次 —— 同一个上游被同一页问两
 * 遍，是那种只有翻网络面板才会发现的浪费。
 *
 * 五分钟一次。活动是几天前排的，比这更勤没有任何东西会变；本站那条路由后面还有
 * 一份 60 秒的服务端缓存（`server/activityBoard.ts`），真正打到 can-api 的次数远
 * 小于这里的频率。
 * ------------------------------------------------------------------ */
const board = ref<ActivityBoard | null>(null);
const BOARD_REFRESH_MS = 5 * 60 * 1000;

/**
 * 这一页的钟。
 *
 * 活动卡和预约卡上的「进行中」「还有多久」只跟时间有关，不跟取数有关 —— 一场活
 * 动开场的那一刻，卡片该自己翻过去，而不是等下一次请求回来才翻。一只钟喂两张
 * 卡，而不是每张卡各起一个定时器。
 */
const now = ref(Date.now());

let interval: ReturnType<typeof setInterval> | null = null;
let boardInterval: ReturnType<typeof setInterval> | null = null;
let clock: ReturnType<typeof setInterval> | null = null;
let observer: MutationObserver | null = null;

/**
 * 正在飞的那一次取数。
 *
 * 三十秒一轮，而一次取数可以慢过三十秒 —— 手机换基站、上游抖一下，都够。没有
 * 这个 AbortController 的时候，慢的那一次回来得比后一次晚，于是它把**更新的**
 * 一份数据覆盖成旧的：屏幕上飞机整体往回跳一格，然后下一轮再跳回来。看起来像
 * 地图在抖，而不像一次请求乱序。
 *
 * `RadarBookings.vue` 和 `RadarAirport.vue` 早就是这么写的，这一条是漏的那个。
 */
let inflight: AbortController | null = null;

/* 24 小时制：这是一张航空的图，旁边的时段也全是 `12:00–15:59Z` 这种写法；而且
 * 等宽字下 `AM`/`PM` 会让状态条的宽度随时段跳一下。 */
const lastUpdateLabel = computed(() =>
  lastUpdate.value
    ? lastUpdate.value.toLocaleTimeString([], { hourCycle: "h23" })
    : t("never"),
);

async function fetchData() {
  // 上一次还没回来就不要它了：晚到的旧数据会覆盖新数据（见 `inflight` 上面）。
  inflight?.abort();
  const current = (inflight = new AbortController());
  try {
    loading.value = true;
    error.value = null;
    const response = await fetch(DATAFEED_URL, { signal: current.signal });
    if (!response.ok) throw new Error(t("error"));
    const payload = (await response.json()) as ApiData;
    // 中止之后才解完的那一次，结果直接丢掉。`abort()` 会让 fetch 抛，但 body
    // 已经在读的那一刻是抛在这一行之后的，所以这里再挡一次。
    if (current.signal.aborted) return;
    data.value = payload;
    lastUpdate.value = new Date();
  } catch (err) {
    // 自己中止的不是错误，更不该把上一份好数据旁边点亮一个红字。
    if (current.signal.aborted) return;
    error.value = err instanceof Error ? err.message : t("error");
  } finally {
    // 被顶掉的那一次不碰 loading —— 顶替它的那一次还在飞。
    if (!current.signal.aborted) loading.value = false;
  }
}

/** 活动板。取不到就保留上一次的 —— 一次超时不该把卡片清空。 */
async function fetchBoard() {
  const next = await fetchActivityBoard();
  if (next) board.value = next;
}

function syncTheme() {
  theme.value = document.documentElement.classList.contains("dark")
    ? "dark"
    : "light";
}

/**
 * Escape 依次收掉压在地图上的东西。
 *
 * 顺序是「后开的先关」：设置浮层 → 选中的卡片 → 整列。一次按键只关一层，否则在
 * 手机上按一下就回到了空地图，而人多半只是想关掉刚点开的那个下拉。
 */
function onGlobalKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  if (settingsOpen.value) {
    settingsOpen.value = false;
  } else if (selected.value) {
    selected.value = null;
  } else if (railOpen.value && window.innerWidth < 1024) {
    railOpen.value = false;
  }
}

onMounted(() => {
  syncTheme();
  settings.value = loadSettings();

  // 先读 URL 再取数据：选中的那个键要在第一帧就传给地图，否则地图会先画一遍没有
  // 选中的画面再跳一次。
  initialView.value = readView(window.location.search);
  if (initialView.value.selected) selected.value = initialView.value.selected;
  // 跟随暗色模式切换（替代 next-themes 响应式）
  observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });

  // 手机上一进来先看地图；带着 ?sel= 进来的除外 —— 那种链接的全部意义就是那张卡。
  railOpen.value = window.innerWidth >= 1024 || !!initialView.value.selected;

  document.addEventListener("keydown", onGlobalKeydown);
  fetchData();
  interval = setInterval(fetchData, 30000);
  fetchBoard();
  boardInterval = setInterval(fetchBoard, BOARD_REFRESH_MS);
  clock = setInterval(() => (now.value = Date.now()), 30000);
});

onBeforeUnmount(() => {
  inflight?.abort();
  if (interval) clearInterval(interval);
  if (boardInterval) clearInterval(boardInterval);
  if (clock) clearInterval(clock);
  if (observer) observer.disconnect();
  document.removeEventListener("keydown", onGlobalKeydown);
});

/**
 * Observers are dropped from the feed here, once, so nothing downstream has to
 * remember to exclude them: they work no position, own no airspace and cannot
 * be called, so they are not traffic — not on the map, not in the list, not in
 * the count.
 */
const OBSERVER_FACILITY = 0;

const controllers = computed(
  () =>
    data.value?.controllers.filter((c) => c.facility !== OBSERVER_FACILITY) ??
    [],
);

function matchesText(value: string | undefined): boolean {
  const needle = filter.value.text.trim().toLowerCase();
  if (!needle) return true;
  return (value ?? "").toLowerCase().includes(needle);
}

const filteredControllers = computed(() =>
  controllers.value.filter((c) => matchesText(c.callsign)),
);
const filteredPilots = computed(
  () => data.value?.pilots.filter((p) => matchesFilter(p, filter.value)) ?? [],
);

/** 下拉里只列**当前真的有交通**的机场，按架次排。 */
const departureOptions = computed(() =>
  activeAirports(data.value?.pilots ?? [], "departure"),
);
const arrivalOptions = computed(() =>
  activeAirports(data.value?.pilots ?? [], "arrival"),
);

/**
 * 地图上画哪些飞机。
 *
 * 就是筛出来的那批 —— 地图的增量同步会自己把不在列表里的标记撤掉，所以筛选天然
 * 同步到地图，不需要第二套逻辑。**例外有两架**：选中的那架，把它筛掉之后详情卡
 * 还开着、地图上却没有它，那是一个自相矛盾的画面；以及自己那架，一个筛选条件不
 * 该让人把自己弄丢 —— 尤其是筛选还开着跟随的时候，地图会追着一个画不出来的点。
 */
const mapPilots = computed(() => {
  const visible = filteredPilots.value;
  const keyed = new Set(visible.map((p) => p.cid || p.callsign));
  const extra = [selectedPilot.value, myFlight.value].filter(
    (pilot): pilot is Pilot => {
      if (!pilot) return false;
      const key = pilot.cid || pilot.callsign;
      if (keyed.has(key)) return false;
      keyed.add(key);
      return true;
    },
  );
  return extra.length ? [...visible, ...extra] : visible;
});

/* 图例。原来它横在状态条里，只在 xl 以上才显示 —— 也就是最需要它的那批小屏幕
 * 看不到。挪进设置浮层：那是一个人主动打开去理解这张图的地方，而不是一条永远
 * 占着一行的装饰。 */
const facilityLegend = [2, 3, 4, 5, 7, 6].map((facility) => ({
  label: getFacilityName(facility),
  color: facilityColor(facility),
}));
const altitudeScale = computed(() => altitudeLegend(theme.value));

/* 空域那三格。它们在重构里一度整个丢了 —— 状态条上原来有一行，搬进设置时只带
 * 上了席位色和高度色阶。少了它们，地图上那片青色的填色和满屏的灰色网格就没有任
 * 何地方解释过是什么。
 *
 * 颜色来自 AREA_COLORS，和地图画出来的是同一批值，不是照着抄的第二份。 */
const areaLegend = computed(() => [
  // 覆盖范围环画的是席位自己的颜色，没有单一色号 —— 用进近的那个，因为环几乎
  // 只出现在没有 TRACON 几何的进近席位上（见 RadarMap 的 rangeStyle）。
  { label: t("legend.range"), color: facilityColor(5), ring: true },
  { label: t("legend.activeAreas"), color: AREA_COLORS.active, ring: false },
  {
    label: t("legend.inactiveAreas"),
    color: AREA_COLORS.idle[theme.value],
    ring: false,
  },
]);

/* Selection is shared between the list and the map: clicking either one
 * highlights the other, and the map centres on it. */
const mapRef = ref<InstanceType<typeof RadarMap> | null>(null);
const railRef = ref<HTMLElement | null>(null);
const selected = ref<string | null>(null);

function select(key: string | null) {
  selected.value = selected.value === key ? null : key;
  if (!selected.value) return;

  mapRef.value?.focus(selected.value);

  /* 飞机和席位的详情在左边一栏，机场仍然在右边那一摞里 —— 所以「选中之后名单要
   * 怎么办」这件事，两者的答案不一样。
   *
   * 窄屏上没有左右可分，两栏都是压在地图上的底部抽屉，叠在一起就是两层挡板。所
   * 以选中飞机或席位时把名单收起来，让详情独占那块位置；机场卡本身就在名单那一
   * 摞里，收掉名单等于把它一起收掉，那当然不行。 */
  const detailIsOwnColumn = !key?.startsWith("apt:");
  if (detailIsOwnColumn && window.innerWidth < 1024) {
    railOpen.value = false;
    return;
  }

  // 从列表里点开一张卡时，把这一列滚回顶部 —— 新开的卡在最上面，而人的手指可能
  // 停在列表中段。
  railOpen.value = true;
  requestAnimationFrame(() => railRef.value?.scrollTo({ top: 0 }));
}

/* The details card renders whatever is selected. Resolving it from the live
 * data (rather than snapshotting on click) means the figures keep updating
 * while the aircraft is on screen. */
const selectedPilot = computed(() => {
  const key = selected.value;
  if (!key?.startsWith("pilot:")) return null;
  const id = key.slice("pilot:".length);
  return data.value?.pilots.find((p) => (p.cid || p.callsign) === id) ?? null;
});

const selectedStation = computed(() => {
  const key = selected.value;
  if (!key?.startsWith("atc:")) return null;
  const callsign = key.slice("atc:".length);
  return (
    controllers.value.find((c) => c.callsign === callsign) ??
    data.value?.atis.find((a) => a.callsign === callsign) ??
    null
  );
});

/** 选中的机场。`apt:` 前缀是机场标签上那个代码点出来的。 */
const selectedAirport = computed(() => {
  const key = selected.value;
  return key?.startsWith("apt:") ? key.slice("apt:".length) : null;
});

const selectedIsAtis = computed(
  () =>
    !!selectedStation.value &&
    !!data.value?.atis.some(
      (a) => a.callsign === selectedStation.value?.callsign,
    ),
);

/* ------------------------------------------------------------------ *
 * 我的飞机
 *
 * 这一段是「登录之后多出来的东西」的全部。它没有自己的数据源：数据源里本来就
 * 有这架飞机，登录只是让这一页知道**哪一架是你的**（`cid === username`，见
 * lib/member.ts）。所以没登录时下面这些全是 null 和 false，一行请求都不多发。
 * ------------------------------------------------------------------ */

const signedIn = computed(() => !!props.member);

/* 活动板的两个读者。空数组而不是 null：两张卡各自决定「没有内容时怎么办」，一
 * 个还没取到的 null 和一个真的空掉的板子，在它们眼里是同一件事。 */
const activities = computed(() => board.value?.activities ?? []);
const activitySeats = computed(() => board.value?.seats ?? []);

/** 自己那架飞机的键，没登录或者没连线时是 null。 */
const myKey = computed(() => myFlightKey(data.value?.pilots, props.member));

const myFlight = computed(() => {
  const key = myKey.value;
  if (!key) return null;
  const id = key.slice("pilot:".length);
  return data.value?.pilots.find((p) => (p.cid || p.callsign) === id) ?? null;
});

/**
 * 这一次打开先别跟随。
 *
 * 带着 `?sel=` 进来的链接多半是别人发的，它的全部意义就是「看这架」。这时候
 * 就算设置里存着「跟随」，也要按住 —— 否则画面会在三十秒后的下一次刷新时被拽
 * 到我自己的飞机上，把这条链接吃掉，而且是在人已经开始看了之后。
 *
 * 是**这一次**而不是把设置改掉：那是这个人的长期选择，不该被一条别人发来的链
 * 接悄悄清空。他自己按一下按钮就解除。
 */
const followSuppressed = ref(false);

/**
 * 跟随开着吗。
 *
 * 值存在设置里（跟着浏览器走），但**没连线时一律当作关**：跟随一架不存在的飞
 * 机是个没有意义的状态，而按钮亮着却什么都不动，看着像坏了。
 */
const following = computed(
  () => settings.value.followMine && !!myKey.value && !followSuppressed.value,
);

/**
 * 点「我的飞机」。
 *
 * 一个按钮两件事：选中它（详情卡打开、地图居中、航迹画出来），以及打开跟随。
 * 再点一次只关跟随，不取消选中 —— 人多半是想停下来看看别处，而不是把刚打开的
 * 那张卡关掉。
 */
function toggleFollowMine() {
  const key = myKey.value;
  if (!key) return;

  if (following.value) {
    settings.value.followMine = false;
    return;
  }

  // 他自己按的，那条链接的优先权到此为止。
  followSuppressed.value = false;
  settings.value.followMine = true;
  if (selected.value !== key) select(key);
  else mapRef.value?.focus(key);
}

/**
 * 重新进来时，如果上次是跟着自己飞的，就接着跟。
 *
 * 挂载时做不了 —— 那时数据源还没回来，不知道你在不在天上。所以看的是「自己那
 * 架第一次出现」这一刻：一次起飞，或者一次刷新页面。
 *
 * **带着 `?sel=` 进来的链接除外。** 那种链接的全部意义就是「看这架」，而它多
 * 半是别人发来的；把画面立刻拽到我自己的飞机上，等于把这条链接吃掉。
 */
const followHandled = ref(false);
watch(myKey, (key) => {
  if (!key || followHandled.value) return;
  followHandled.value = true;
  if (!settings.value.followMine) return;
  if (initialView.value.selected) {
    followSuppressed.value = true;
    return;
  }
  select(key);
});

/** 地图当前的中心和缩放，由地图的 moveend 回报。 */
const viewport = ref<{ lat: number; lon: number; zoom: number } | null>(null);

/**
 * 把「在看什么」写回地址栏。
 *
 * `replaceState` 而不是 `pushState`：地图每拖一下都进一次历史记录的话，返回键就
 * 变成了逐帧倒放，而人按返回是想离开这一页。
 *
 * 只有选中和视口进 URL，设置不进 —— 发给别人的链接不该把我的底图口味带过去。
 */
function syncUrl() {
  if (typeof window === "undefined") return;
  const query = writeView({
    selected: selected.value,
    lat: viewport.value?.lat ?? null,
    lon: viewport.value?.lon ?? null,
    zoom: viewport.value?.zoom ?? null,
  });
  window.history.replaceState(null, "", query || window.location.pathname);
}

function onMapMove(next: { lat: number; lon: number; zoom: number }) {
  viewport.value = next;
  syncUrl();
}

watch(selected, syncUrl);
watch(settings, (next) => saveSettings(next), { deep: true });

/* ------------------------------------------------------------------ *
 * 大洋航迹（NAT / PACOTS）
 *
 * 开关只给有航行资料权限的成员（aipAccess ≥ 1 或教员）；真正的门是 can-db。
 * 开着时取一次、之后每 15 分钟重取。401/403 说明权限没了：悄悄收起图层、关掉
 * 开关，不弹错。别的失败保留上一次画好的线，下一轮再试。
 * ------------------------------------------------------------------ */

const oceanicAllowed = computed(() => canSeeOceanic(props.member));
const oceanicOn = computed(
  () => oceanicAllowed.value && settings.value.oceanicTracks,
);
const oceanicTracks = ref<OceanicFeature[]>([]);
let oceanicTimer: ReturnType<typeof setInterval> | null = null;

async function loadOceanic() {
  const result = await fetchOceanic();
  if (!oceanicOn.value) return;
  if (result.ok) {
    oceanicTracks.value = result.data.features;
  } else if (result.status === 401 || result.status === 403) {
    oceanicTracks.value = [];
    settings.value.oceanicTracks = false;
  }
}

function stopOceanic() {
  if (oceanicTimer) clearInterval(oceanicTimer);
  oceanicTimer = null;
}

watch(
  oceanicOn,
  (on) => {
    stopOceanic();
    if (!on) {
      oceanicTracks.value = [];
      return;
    }
    void loadOceanic();
    oceanicTimer = setInterval(() => void loadOceanic(), OCEANIC_REFRESH_MS);
  },
  { immediate: true },
);

onBeforeUnmount(stopOceanic);

/* ------------------------------------------------------------------ *
 * 地图控件
 * ------------------------------------------------------------------ */

const zoom = computed(() => mapRef.value?.zoom ?? 0);
const zoomRange = computed(() => mapRef.value?.zoomRange ?? [0, 18]);
</script>

<template>
  <div class="radar">
    <!-- 地图。整块内容区都是它。 -->
    <div class="radar_map">
      <RadarMap
        v-if="data"
        ref="mapRef"
        :controllers="controllers"
        :pilots="mapPilots"
        :atis="data.atis"
        :theme="theme"
        :selected="selected"
        :mine="myKey"
        :follow="following"
        :settings="settings"
        :oceanic-tracks="oceanicTracks"
        :oceanic-labels="{
          track: t('oceanic.track'),
          levels: t('oceanic.levels'),
          valid: t('oceanic.valid'),
        }"
        :initial-view="initialView"
        @select="select($event)"
        @move="onMapMove"
        @follow-cancel="settings.followMine = false"
      />
      <div v-else class="radar_placeholder">
        <p>{{ loading ? t("loading") : t("noData") }}</p>
      </div>
    </div>

    <!-- 左上：在线数和更新时间 -->
    <div class="radar_status">
      <span class="radar_status_group">
        <span
          class="radar_status_dot"
          :class="{ 'radar_status_dot--stale': !!error }"
          aria-hidden="true"
        />
        <span class="vr-label radar_status_label">{{ t("controllers") }}</span>
        <VrBubble type="secondary">{{ controllers.length }}</VrBubble>
      </span>

      <span class="radar_status_group">
        <span class="vr-label radar_status_label">{{ t("pilots") }}</span>
        <VrBubble>{{ data?.pilots.length ?? 0 }}</VrBubble>
      </span>

      <!-- 我的飞机。

           只有登录着的人看得到 —— 没登录时这里什么都不加，页眉上那个「登录」
           已经是入口了，在全网最公开的这一页再摆一句劝人登录的话，是把状态条
           当广告位。

           连着线时它是一个开关：按下去选中自己那架并跟着它；再按一次停下来。
           没连线时它是一格灰的说明，因为「功能在哪儿」这件事，等人真的连上线
           那一刻再去找是找不到的。 -->
      <template v-if="signedIn">
        <VrButton
          v-if="myFlight"
          class="radar_mine"
          type="secondary"
          size="S"
          :active="following"
          :aria-pressed="following"
          :title="following ? t('mine.stop') : t('mine.follow')"
          @click="toggleFollowMine"
        >
          <template #icon><Icon name="paperAirplane" /></template>
          <span class="vr-mono">{{ myFlight.callsign }}</span>
        </VrButton>
        <span v-else class="radar_mine_idle">{{ t("mine.offline") }}</span>
      </template>

      <span v-if="error" class="radar_status_error">{{ error }}</span>
      <span v-else class="radar_status_time vr-mono">{{
        lastUpdateLabel
      }}</span>

      <VrButton
        type="secondary"
        size="S"
        icon
        :disabled="loading"
        :aria-label="t('refresh')"
        :title="t('refresh')"
        @click="fetchData"
      >
        <template #icon>
          <Icon name="arrowPath" :class="{ 'radar-spin': loading }" />
        </template>
      </VrButton>
    </div>

    <!-- 左下：地图控件 -->
    <div class="radar_controls">
      <VrButton
        type="secondary-black"
        size="S"
        icon
        :active="settingsOpen"
        :aria-label="t('settings.title')"
        :aria-expanded="settingsOpen"
        :title="t('settings.title')"
        @click="settingsOpen = !settingsOpen"
      >
        <template #icon><Icon name="cog6Tooth" /></template>
      </VrButton>

      <VrButton
        class="radar_controls--desktop"
        type="secondary-black"
        size="S"
        icon
        :disabled="zoom >= zoomRange[1]"
        aria-label="+"
        title="+"
        @click="mapRef?.zoomIn()"
      >
        <template #icon><Icon name="plus" /></template>
      </VrButton>

      <VrButton
        class="radar_controls--desktop"
        type="secondary-black"
        size="S"
        icon
        :disabled="zoom <= zoomRange[0]"
        aria-label="−"
        title="−"
        @click="mapRef?.zoomOut()"
      >
        <template #icon><Icon name="minus" /></template>
      </VrButton>

      <VrButton
        type="secondary-black"
        size="S"
        icon
        :aria-label="t('fitAll')"
        :title="t('fitAll')"
        @click="mapRef?.fitAll()"
      >
        <template #icon><Icon name="viewfinderCircle" /></template>
      </VrButton>
    </div>

    <!-- 设置。地图控件那一列的上方，和触发它的按钮挨着。 -->
    <div
      v-if="settingsOpen"
      class="radar_settings vr-appear-bottom"
      role="dialog"
      :aria-label="t('settings.title')"
    >
      <div class="radar_settings_head">
        <span class="vr-h5">{{ t("settings.title") }}</span>
        <button
          type="button"
          class="vr-popup-action"
          :aria-label="t('settings.close')"
          @click="settingsOpen = false"
        >
          <Icon name="xMark" />
        </button>
      </div>

      <div class="radar_settings_body">
        <label for="radar-basemap" class="vr-label radar_settings_k">{{
          t("settings.basemap")
        }}</label>
        <select
          id="radar-basemap"
          v-model="settings.basemap"
          class="input radar_settings_select"
        >
          <option value="auto">{{ t("settings.basemapAuto") }}</option>
          <option value="dark">{{ t("settings.basemapDark") }}</option>
          <option value="light">{{ t("settings.basemapLight") }}</option>
          <option value="satellite">
            {{ t("settings.basemapSatellite") }}
          </option>
        </select>

        <span class="vr-label radar_settings_k">{{
          t("settings.layers")
        }}</span>
        <label class="radar_settings_toggle">
          <input v-model="settings.boundaries" type="checkbox" />
          {{ t("settings.boundaries") }}
        </label>
        <label class="radar_settings_toggle">
          <input v-model="settings.airportTags" type="checkbox" />
          {{ t("settings.airportTags") }}
        </label>
        <label class="radar_settings_toggle">
          <input v-model="settings.rangeRings" type="checkbox" />
          {{ t("settings.rangeRings") }}
        </label>
        <label v-if="oceanicAllowed" class="radar_settings_toggle">
          <input v-model="settings.oceanicTracks" type="checkbox" />
          {{ t("settings.oceanicTracks") }}
        </label>

        <label for="radar-units" class="vr-label radar_settings_k">{{
          t("settings.units")
        }}</label>
        <select
          id="radar-units"
          v-model="settings.units"
          class="input radar_settings_select"
        >
          <option value="aviation">{{ t("settings.unitsAviation") }}</option>
          <option value="metric">{{ t("settings.unitsMetric") }}</option>
        </select>

        <!-- 图例 -->
        <span class="vr-label radar_settings_k">{{ t("legendTitle") }}</span>
        <div class="radar_legend">
          <span
            v-for="item in facilityLegend"
            :key="item.label"
            class="vr-chip"
            :style="{ backgroundColor: item.color }"
          >
            {{ item.label }}
          </span>
        </div>
        <ul class="radar_legend_keys">
          <li v-for="item in areaLegend" :key="item.label">
            <span
              class="radar_legend_swatch"
              :class="{ 'radar_legend_swatch--ring': item.ring }"
              :style="
                item.ring
                  ? { borderColor: item.color }
                  : { backgroundColor: item.color }
              "
              aria-hidden="true"
            />
            {{ item.label }}
          </li>
        </ul>

        <div class="radar_legend_ramp">
          <span class="radar_legend_ramp_bar" aria-hidden="true">
            <span
              v-for="step in altitudeScale"
              :key="step.label"
              :style="{ backgroundColor: step.color }"
            />
          </span>
          <span class="radar_legend_ramp_ends vr-mono">
            {{ altitudeScale[0].label }} –
            {{ altitudeScale[altitudeScale.length - 1].label }}
          </span>
        </div>
      </div>
    </div>

    <!-- 左侧：选中的飞机 / 席位。

         它在**地图左边**，和右边那一摞名单分开 —— 一边是「网络上有谁」，一边是
         「我正在看谁」。两件事同时占着右边一列时，选中一架飞机会把名单整个推下
         去，而人多半是想一边看这架、一边在名单里挑下一架。

         窄屏上没有「左边」可言，所以它变成底部的一张抽屉，并且**选中的同时把名
         单那张收起来** —— 见 select()。 -->
    <div v-if="selectedPilot || selectedStation" class="radar_detail">
      <RadarDetails
        :messages="messages"
        :pilot="selectedPilot"
        :controller="selectedStation"
        :is-atis="selectedIsAtis"
        :theme="theme"
        @close="selected = null"
        @locate="selected && mapRef?.focus(selected)"
      />
    </div>

    <!-- 右侧那一摞卡片 -->
    <div v-if="railOpen" ref="railRef" class="radar_rail">
      <RadarAirport
        :messages="messages"
        :icao="selectedAirport"
        :pilots="data?.pilots ?? []"
        :controllers="controllers"
        :atis="data?.atis ?? []"
        :theme="theme"
        @close="selected = null"
        @select="select($event)"
      />

      <RadarTraffic
        v-model:filter="filter"
        v-model:tab="activeTab"
        v-model:collapsed="trafficCollapsed"
        :messages="messages"
        :controllers="filteredControllers"
        :pilots="filteredPilots"
        :departure-options="departureOptions"
        :arrival-options="arrivalOptions"
        :selected="selected"
        :mine="myKey"
        :theme="theme"
        @select="select($event)"
      />

      <!-- 活动。夹在交通和预约之间，这三张卡是一条时间轴：现在谁在线 → 将要
           发生什么事 → 那些事和别的时段各会有谁开席。

           **近期没有活动时整张卡不出现。** 一张永远空着的卡压在全网最公开的这一
           页上，是每个人每次都要滑过去的一格噪音；而活动是间歇发生的东西，它不
           在的时候不需要一个位置说它不在。 -->
      <RadarActivities
        v-if="activities.length"
        v-model:collapsed="activitiesCollapsed"
        :messages="messages"
        :activities="activities"
        :now="now"
        :site-origin="siteOrigin"
      />

      <!-- 预约管制。最后一张，因为它最细 —— 上面两张说的是「有没有」，它说的是
           「具体是谁、几点」。

           卡上两段的可见性不一样：**活动席位人人可见**（上游那条是公开的），
           **个人预约登录之后才有**（上游挂在 `WithPilot` 后面）。所以这里的 v-if
           不是「登录了吗」而是「有没有东西可看」—— 匿名访客在有活动席位时照样看
           得到这张卡，而登录着的人一直看得到，因为「今晚没有人预约」本身就是信
           息。理由写在 `lib/schedule.ts` 顶上。 -->
      <RadarBookings
        v-if="signedIn || activitySeats.length"
        v-model:collapsed="bookingsCollapsed"
        :messages="messages"
        :controllers="controllers"
        :selected="selected"
        :seats="activitySeats"
        :signed-in="signedIn"
        :member-id="member?.username ?? null"
        :now="now"
        :site-origin="siteOrigin"
        @select="select($event)"
      />
    </div>

    <!-- 整列的开关。收起来之后它是屏幕上唯一还指向那一列的东西，所以它不能跟着
         一起消失 —— 位置固定在右上角，开合只换图标。 -->
    <VrButton
      class="radar_rail-toggle"
      type="secondary-black"
      size="S"
      icon
      :aria-expanded="railOpen"
      :aria-label="railOpen ? t('hidePanel') : t('showPanel')"
      :title="railOpen ? t('hidePanel') : t('showPanel')"
      @click="railOpen = !railOpen"
    >
      <template #icon>
        <Icon :name="railOpen ? 'xMark' : 'bars3'" />
      </template>
    </VrButton>
  </div>
</template>

<style scoped>
.radar {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  background: var(--surface);
}

.radar_map {
  position: absolute;
  inset: 0;
  z-index: 0;
}

.radar_placeholder {
  display: flex;
  align-items: center;
  justify-content: center;

  height: 100%;

  font-size: 13px;
  color: var(--color-faint);

  background: var(--surface-raised);
}

/* ——— 左上：状态条 ——— */

.radar_status {
  position: absolute;
  z-index: 5;
  top: 12px;
  left: 12px;

  display: flex;
  gap: 10px;
  align-items: center;

  max-width: calc(100% - 24px);
  padding: 4px 6px 4px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-card);

  background: var(--surface-raised);
  box-shadow: var(--shadow-popover);
}

.radar_status_group {
  display: flex;
  gap: 6px;
  align-items: center;
}

.radar_status_label {
  color: var(--color-faint);
}

/* 一个还在跳的心跳点。取数失败时停下来并转红 —— 「更新于 12:04」本身不会告诉
   人这个时间已经十分钟没动过了。 */
.radar_status_dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-success);
  animation: radar-pulse 2s ease-in-out infinite;
}
.radar_status_dot--stale {
  background: var(--color-danger);
  animation: none;
}
@media (prefers-reduced-motion: reduce) {
  .radar_status_dot {
    animation: none;
  }
}

@keyframes radar-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.radar_status_time {
  font-size: 11px;
  color: var(--color-faint);
}

.radar_status_error {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-danger);
}

/* ——— 我的飞机 ——— */

/* 按下去（跟随开着）时用品牌色，和地图上那架飞机戴着的圈是同一个颜色 —— 两处
   的关系要一眼看得出来，否则那个圈只是一个没人解释过的记号。 */
.radar_mine {
  gap: 6px;
  padding-right: 10px;
  padding-left: 8px;
  font-size: 12px;
}
.radar_mine.vr-btn--active {
  color: var(--color-on-can);
  background: var(--color-can);
}
.radar_mine.vr-btn--active:hover {
  background: var(--color-can-dark);
}

.radar_mine_idle {
  font-size: 11px;
  color: var(--color-faint);
  white-space: nowrap;
}

.radar-spin {
  animation: radar-rotate 1s linear infinite;
}
@keyframes radar-rotate {
  to {
    transform: rotate(360deg);
  }
}

/* ——— 左下：控件 ——— */

.radar_controls {
  position: absolute;
  z-index: 5;
  bottom: 28px;
  left: 12px;

  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* ——— 设置 ——— */

.radar_settings {
  position: absolute;
  z-index: 6;
  bottom: 28px;
  left: 56px;

  width: 260px;
  max-width: calc(100vw - 80px);
  max-height: calc(100dvh - 160px);
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-card);

  background: var(--surface);
  box-shadow: var(--shadow-popover);
}

.radar_settings_head {
  position: sticky;
  top: 0;

  display: flex;
  align-items: center;
  justify-content: space-between;

  padding: 8px 12px;
  border-bottom: 1px solid var(--border-subtle);

  background: var(--surface);
}

.radar_settings_body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px 12px;
}

.radar_settings_k {
  margin-top: 6px;
  color: var(--color-faint);
}
.radar_settings_k:first-child {
  margin-top: 0;
}

.radar_settings_select {
  min-height: 32px;
  font-size: 12px;
}

.radar_settings_toggle {
  display: flex;
  gap: 8px;
  align-items: center;

  font-size: 12px;
  color: var(--color-ink);

  cursor: pointer;
}
.radar_settings_toggle input {
  accent-color: var(--color-can);
}

.radar_legend {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.radar_legend_keys {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.radar_legend_keys li {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 11px;
  color: var(--color-muted);
}

.radar_legend_swatch {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: var(--radius-control);
}
/* 空心的那一个 —— 覆盖范围环在地图上就是一个没有填色的圈。 */
.radar_legend_swatch--ring {
  border: 1px solid currentColor;
  border-radius: 50%;
  background: transparent;
}

.radar_legend_ramp {
  display: flex;
  gap: 8px;
  align-items: center;
}

.radar_legend_ramp_bar {
  display: flex;
  overflow: hidden;
  border-radius: var(--radius-control);
}
.radar_legend_ramp_bar span {
  width: 18px;
  height: 8px;
}

.radar_legend_ramp_ends {
  font-size: 10px;
  color: var(--color-faint);
}

/* ——— 左侧：详情 ——— */

.radar_detail {
  position: absolute;
  z-index: 5;
  /* 让开左上角的状态条（12 + 40 高 + 12 的空隙）。 */
  top: 64px;
  left: 12px;
  /* 也让开左下角那一列控件：四个 32px 的方块加三道 8px 的缝是 152px，控件本身
     从 bottom: 28px 起，再留 12px 的空隙。写死这个数是因为控件的数量是写死的 ——
     加第五个按钮时这里要跟着改，所以两处都留了这句注释。 */
  bottom: 192px;

  display: flex;
  flex-direction: column;

  width: 380px;
  max-width: calc(100vw - 24px);
  overflow-y: auto;
  scrollbar-width: none;

  /* 和右边那一列同理：只有卡片接事件，空白处仍然是可以拖的地图。 */
  pointer-events: none;
}
.radar_detail::-webkit-scrollbar {
  display: none;
}

/* ——— 右侧的卡片列 ——— */

.radar_rail {
  position: absolute;
  z-index: 5;
  top: 12px;
  right: 12px;
  bottom: 12px;

  display: flex;
  flex-direction: column;
  gap: 8px;

  width: 380px;
  max-width: calc(100vw - 24px);
  overflow-y: auto;
  scrollbar-width: none;

  /* 列本身不接事件，只有卡片接 —— 卡片之间的缝隙和列底部的空白仍然是可以拖动
     的地图。少了这一条，右边 380px 宽的一条就整个变成了死区。 */
  pointer-events: none;
}
.radar_rail::-webkit-scrollbar {
  display: none;
}

/* 给右上角那个开关让出位置。 */
.radar_rail > :first-child {
  margin-top: 40px;
}

/* 卡片按自己的高度排，放不下时整列滚动，而不是一起被压扁 —— 不加这一条，卡片
   的 `overflow-y: auto` 让它们的最小高度归零，四张卡平分一屏，交通名单在 900px
   高的窗口里只剩两行半，手机抽屉里一行都不剩。 */
.radar_rail > * {
  flex-shrink: 0;
}

.radar_rail-toggle {
  position: absolute;
  z-index: 6;
  top: 12px;
  right: 12px;
}

/* ——— 手机 ——— */

@media (max-width: 1023px) {
  /* 卡片列变成底部的一张抽屉。放在下面而不是仍然贴右边：单手够得着的是屏幕
     下半部分，而右上角是最够不着的那个角。 */
  /* 抽屉的下沿要让开版权条那一行。抽屉盖住它的话，署名就只在抽屉关着的时候
     可见 —— VATSpy 是 CC BY-SA，署名得在展示它的地方一直看得到。 */
  /* 详情在窄屏上也是同一张底部抽屉 —— 没有左右可分。它和名单永远不会同时出现
     （select() 里选中飞机/席位时把名单收掉），所以两者可以占同一块位置。 */
  .radar_detail,
  .radar_rail {
    top: auto;
    right: 8px;
    bottom: 22px;
    left: 8px;

    width: auto;
    max-height: 58dvh;
  }

  .radar_rail > :first-child {
    margin-top: 0;
  }

  /* 控件挪到右边中段：左下角被抽屉占了，而右上角是那个开关。 */
  .radar_controls {
    top: 64px;
    bottom: auto;
    left: auto;
    right: 12px;
  }

  /* 缩放按钮在触摸屏上是多余的 —— 双指捏合更快，而那两个按钮正好占掉抽屉上面
     仅剩的一点地图。 */
  .radar_controls--desktop {
    display: none;
  }

  .radar_settings {
    top: 64px;
    right: 56px;
    bottom: auto;
    left: auto;
  }

  .radar_status {
    gap: 8px;
    padding: 3px 5px 3px 8px;
  }

  /* 手机上这行文字会把状态条挤到换行。心跳点和数字已经说明了同样的事。 */
  .radar_status_time {
    display: none;
  }

  /* 同理。「未连线」是一句解释，让它把状态条挤换行就本末倒置了 —— 真的连上线
     之后那个带呼号的按钮还是在的，那才是要占住的位置。 */
  .radar_mine_idle {
    display: none;
  }
}
</style>
