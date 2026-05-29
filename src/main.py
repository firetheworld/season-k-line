"""
A 股季线形态分析脚本

基于季度 K 线视角，筛选长期向上的股票：
  - 以 30 季均线 (MA30) 作为长期生命线
  - 要求 MA30 至少连续 10 个季度向上
  - 根据当前股价相对 MA30 的偏离度划分形态状态
"""

import time
from datetime import datetime
from pathlib import Path

import akshare as ak
import numpy as np
import pandas as pd


# ===================== 可配置参数 =====================
START_DATE = "20150101"          # 历史数据起始日
MIN_DAILY_BARS = 600             # 最少日线数据量（不足则跳过）
MIN_QUARTER_BARS = 40            # 最少季线数据量
MA_WINDOW = 30                   # 季均线窗口（30 季）
TREND_QUARTERS = 10              # 要求 MA30 连续向上的季度数
LIMIT = None                      # 设置为整数则只跑前 N 只股票，None 跑全市场
SLEEP_BETWEEN = 1.0              # 每只股票之间的休眠秒数，避免被限流

# 输出目录：项目根目录下的 output/
PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUTPUT_DIR = PROJECT_ROOT / "output"

# 本地缓存：把全 A 股日线/名单缓存下来，命中缓存就不再调外网
USE_CACHE = True                 # 是否启用缓存
CACHE_DIR = PROJECT_ROOT / "cache"
CACHE_TTL_DAYS = 7             # 缓存有效期（天），到期后下次访问会自动重拉
# =====================================================


def classify_status(curr_close: float, curr_ma30: float) -> tuple[str, float]:
    """根据股价与 MA30 的关系返回 (形态状态, 偏离度)。"""
    dist = (curr_close - curr_ma30) / curr_ma30
    abs_dist = abs(dist)

    if dist > 0.15:
        status = "持股/高位"
    elif dist < -0.15:
        status = "形态走坏(跌破)"
    elif abs_dist <= 0.05:
        status = "买入区(回踩/支撑)"
    elif abs_dist <= 0.15:
        status = "关注区(临近)"
    else:
        status = "持股/高位"

    return status, dist


def _with_market_prefix(code: str) -> str:
    """给纯数字代码加 sh/sz/bj 前缀（新浪、腾讯接口要求）。"""
    code = str(code).zfill(6)
    if code.startswith(("60", "68", "9", "11", "13", "5")):
        return f"sh{code}"
    if code.startswith(("00", "30", "20")):
        return f"sz{code}"
    if code.startswith(("4", "8")):
        return f"bj{code}"
    return code


def _normalize_daily(df: pd.DataFrame) -> pd.DataFrame:
    """把不同源的日线 DataFrame 统一成包含「日期」「收盘」两列。"""
    rename_map = {"date": "日期", "close": "收盘"}
    df = df.rename(columns=rename_map)
    return df[["日期", "收盘"]].copy()


def fetch_daily(code: str, start_date: str) -> pd.DataFrame | None:
    """
    多源回退获取前复权日线，顺序：新浪 → 腾讯 → 东方财富。

    返回包含「日期」「收盘」两列的 DataFrame；全部失败返回 None。
    """
    full_symbol = _with_market_prefix(code)
    end_date = datetime.now().strftime("%Y%m%d")

    # 1) 新浪
    try:
        df = ak.stock_zh_a_daily(
            symbol=full_symbol, start_date=start_date, end_date=end_date, adjust="qfq"
        )
        if df is not None and len(df) > 0:
            return _normalize_daily(df)
    except Exception:
        pass

    # 2) 腾讯
    try:
        df = ak.stock_zh_a_hist_tx(
            symbol=full_symbol, start_date=start_date, end_date=end_date, adjust="qfq"
        )
        if df is not None and len(df) > 0:
            return _normalize_daily(df)
    except Exception:
        pass

    # 3) 东方财富（默认）
    try:
        df = ak.stock_zh_a_hist(
            symbol=code, period="daily", start_date=start_date, adjust="qfq"
        )
        if df is not None and len(df) > 0:
            return df[["日期", "收盘"]].copy()
    except Exception:
        pass

    return None


# ===================== 本地缓存 =====================
def _is_cache_fresh(p: Path, ttl_days: int) -> bool:
    """文件存在且最后修改时间在 ttl_days 内则视为新鲜。"""
    if not p.exists():
        return False
    age_days = (time.time() - p.stat().st_mtime) / 86400.0
    return age_days < ttl_days


def _cache_path_daily(code: str) -> Path:
    return CACHE_DIR / "daily" / f"{code}.pkl"


def _cache_path_stock_list() -> Path:
    return CACHE_DIR / "stock_list.pkl"


def get_stock_list_cached() -> pd.DataFrame:
    """带缓存的股票名单获取。每 CACHE_TTL_DAYS 天刷新一次。"""
    p = _cache_path_stock_list()
    if USE_CACHE and _is_cache_fresh(p, CACHE_TTL_DAYS):
        try:
            return pd.read_pickle(p)
        except Exception:
            pass

    df = ak.stock_info_a_code_name().rename(
        columns={"code": "代码", "name": "名称"}
    )
    if USE_CACHE:
        p.parent.mkdir(parents=True, exist_ok=True)
        try:
            df.to_pickle(p)
        except Exception:
            pass
    return df


def fetch_daily_cached(code: str, start_date: str) -> tuple[pd.DataFrame | None, str]:
    """
    带缓存的日线获取（支持增量追加）。

    返回 (df, status)：
      - "hit"         : 完全使用缓存，未访问网络
      - "incremental" : 缓存命中后补拉了若干新行并 append
      - "miss"        : 缓存不存在/损坏/过期，整段重拉
    df 失败为 None。
    """
    # 关闭缓存：直接走网络
    if not USE_CACHE:
        return fetch_daily(code, start_date), "miss"

    p = _cache_path_daily(code)

    # 1) 没缓存或已过期：完整拉一次
    if not _is_cache_fresh(p, CACHE_TTL_DAYS):
        df = fetch_daily(code, start_date)
        if df is not None and len(df) > 0:
            p.parent.mkdir(parents=True, exist_ok=True)
            try:
                df.to_pickle(p)
            except Exception:
                pass
        return df, "miss"

    # 2) 读缓存；损坏则当作 miss 重拉
    try:
        cached = pd.read_pickle(p)
    except Exception:
        df = fetch_daily(code, start_date)
        if df is not None and len(df) > 0:
            p.parent.mkdir(parents=True, exist_ok=True)
            try:
                df.to_pickle(p)
            except Exception:
                pass
        return df, "miss"

    # 3) 判断是否需要增量
    if cached is None or len(cached) == 0:
        return cached, "hit"

    last_date = pd.to_datetime(cached["日期"].iloc[-1]).date()
    today = datetime.now().date()
    if last_date >= today:
        return cached, "hit"

    # 4) 拉增量
    next_start = (last_date + pd.Timedelta(days=1)).strftime("%Y%m%d")
    delta = fetch_daily(code, next_start)
    if delta is None or len(delta) == 0:
        # 没新行（停牌/周末/节假日），刷新 mtime 以延长 TTL
        try:
            p.touch()
        except Exception:
            pass
        return cached, "hit"

    # 5) 合并去重并写回
    merged = pd.concat([cached, delta], ignore_index=True)
    merged["日期"] = pd.to_datetime(merged["日期"])
    merged = (
        merged.drop_duplicates(subset="日期", keep="last")
        .sort_values("日期")
        .reset_index(drop=True)
    )
    try:
        merged.to_pickle(p)
    except Exception:
        pass
    return merged, "incremental"
# ====================================================


def get_stock_analysis() -> pd.DataFrame:
    print("正在获取全A股个股名单（带本地缓存）...")
    # 1. 获取全A股代码与名称（命中缓存就不再访问外网）
    code_name_df = get_stock_list_cached()
    # 剔除ST、新股
    stock_list = code_name_df[
        ~code_name_df["名称"].str.contains("ST|N|C", na=False)
    ]

    if LIMIT is not None:
        stock_list = stock_list.head(LIMIT)

    results = []
    total = len(stock_list)
    cache_hits = 0
    cache_incremental = 0
    print(f"开始分析 {total} 只股票，由于季线计算涉及历史数据，请耐心等待...")

    for i, (_, row) in enumerate(stock_list.iterrows(), start=1):
        code = row["代码"]
        name = row["名称"]

        if i % 50 == 0:
            print(
                f"  进度: {i}/{total}  "
                f"(纯命中: {cache_hits} / 增量: {cache_incremental})"
            )

        try:
            # 2. 获取历史日线数据 (前复权) —— 多源回退 + 本地缓存（增量追加）
            df_daily, cache_status = fetch_daily_cached(code, START_DATE)
            if cache_status == "hit":
                cache_hits += 1
            elif cache_status == "incremental":
                cache_incremental += 1
            if df_daily is None or len(df_daily) < MIN_DAILY_BARS:
                continue

            df_daily["日期"] = pd.to_datetime(df_daily["日期"])
            df_daily.set_index("日期", inplace=True)

            # 3. 将日线转换为季线 (取每个季度末的收盘价)
            # 注意: 新版 pandas 推荐使用 'QE' 替代 'Q'
            try:
                df_q = df_daily["收盘"].resample("QE").last().to_frame()
            except ValueError:
                df_q = df_daily["收盘"].resample("Q").last().to_frame()

            # 4. 计算 30 季均线
            df_q["MA30"] = df_q["收盘"].rolling(window=MA_WINDOW).mean()

            # 5. 逻辑判断
            if len(df_q) < MIN_QUARTER_BARS:
                continue

            curr_close = df_q["收盘"].iloc[-1]
            curr_ma30 = df_q["MA30"].iloc[-1]

            if pd.isna(curr_ma30):
                continue

            # 判断 MA30 长期趋势：至少连续 N 个季度 MA30 向上
            ma30_direction = df_q["MA30"].diff().iloc[-TREND_QUARTERS:]
            is_long_term_up = (ma30_direction > 0).all()
            if not is_long_term_up:
                continue

            status, dist = classify_status(curr_close, curr_ma30)

            # 6. 获取估值数据 (PE 及历史百分位)
            # 注意: akshare 1.18.x 已移除 stock_a_indicator_lg；
            #       老版本仍可用，新版本会保持 NaN（不影响主流程）。
            curr_pe, pe_percentile = np.nan, np.nan
            indicator_fn = getattr(ak, "stock_a_indicator_lg", None)
            if indicator_fn is not None:
                try:
                    indicator_df = indicator_fn(symbol=code)
                    curr_pe = indicator_df["pe"].iloc[-1]
                    pe_percentile = (indicator_df["pe"] < curr_pe).mean() * 100
                except Exception:
                    pass

            results.append(
                {
                    "代码": code,
                    "名称": name,
                    "当前价": curr_close,
                    "30季均线": round(curr_ma30, 2),
                    "偏离度(%)": round(dist * 100, 2),
                    "形态状态": status,
                    "当前PE": curr_pe,
                    "PE历史分位(%)": round(pe_percentile, 2)
                    if not pd.isna(pe_percentile)
                    else np.nan,
                    "备注": f"MA30连续{TREND_QUARTERS}季向上",
                }
            )

            if SLEEP_BETWEEN > 0:
                if cache_status == "miss":
                    time.sleep(SLEEP_BETWEEN)
                elif cache_status == "incremental":
                    # 增量请求只拉几行，少 sleep
                    time.sleep(min(SLEEP_BETWEEN, 0.5))

        except Exception:
            # 单只股票失败不影响整体
            continue

    report_df = pd.DataFrame(results)
    if not report_df.empty:
        report_df.sort_values(by=["形态状态", "偏离度(%)"], inplace=True)

    # 输出到项目根目录的 output/ 文件夹（不存在则自动创建）
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    output_file = OUTPUT_DIR / f"A股季线形态分析_{datetime.now().strftime('%Y%m%d')}.xlsx"
    report_df.to_excel(output_file, index=False)
    print(
        f"分析完成，符合条件 {len(report_df)} 只，"
        f"纯命中 {cache_hits}/{total}，增量 {cache_incremental}/{total}，"
        f"报表已生成: {output_file}"
    )
    return report_df


if __name__ == "__main__":
    get_stock_analysis()
