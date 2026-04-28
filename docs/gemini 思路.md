# 需求
帮我按照K线图形态寻找A股股票，要求是以季度K线角度，看在季线模式下，长期向上的股票，以把季度均线锚定在三十，把长期定为，至少十个季度。
我举几个例子比如中信证券和马应龙

# 回答
要实现这个需求，我们可以使用 Python 的 **AkShare** 库（目前国内最流行的免费金融数据接口库，无需注册开通权限）配合 **Pandas** 进行逻辑计算。

这个脚本的逻辑分为四步：**获取全 A 股列表及日线数据** $\rightarrow$ **转换为季线并计算 MA30** $\rightarrow$ **匹配估值数据** $\rightarrow$ **生成报表**。

### 1. 环境准备
你需要安装以下 Python 库：
```bash
pip install akshare pandas openpyxl
```

### 2. 核心代码实现

```python
import akshare as ak
import pandas as pd
import numpy as np
from datetime import datetime
import time

def get_stock_analysis():
    print("正在获取全A股实时行情及个股名单...")
    # 1. 获取全A股即时行情 (用于获取个股代码和当前价格)
    stock_zh_a_spot_df = ak.stock_zh_a_spot_em()
    # 剔除ST、新股（上市不满30个季度，约7.5年）
    stock_list = stock_zh_a_spot_df[~stock_zh_a_spot_df['名称'].str.contains("ST|N|C")]
    
    results = []

    print(f"开始分析 {len(stock_list)} 只股票，由于季线计算涉及历史数据，请耐心等待...")
    
    # 为了演示方便，这里取前100只，实际运行可去掉 [:100]
    for index, row in stock_list.iterrows():
        code = row['代码']
        name = row['名称']
        
        try:
            # 2. 获取历史日线数据 (前复权)
            # 这里的目的是为了合成季线，所以获取最近10年的数据
            df_daily = ak.stock_zh_a_hist(symbol=code, period="daily", start_date="20150101", adjust="qfq")
            if len(df_daily) < 600: # 数据量太少直接跳过
                continue
            
            df_daily['日期'] = pd.to_datetime(df_daily['日期'])
            df_daily.set_index('日期', inplace=True)

            # 3. 将日线转换为季线
            # 'Q' 代表季度末，取最后一天收盘价
            df_q = df_daily['收盘'].resample('Q').last().to_frame()
            
            # 4. 计算 30 季均线 (MA30)
            df_q['MA30'] = df_q['收盘'].rolling(window=30).mean()
            
            # 5. 逻辑判断
            if len(df_q) < 40: continue # 确保有足够的数据计算斜率
            
            curr_close = df_q['收盘'].iloc[-1]
            curr_ma30 = df_q['MA30'].iloc[-1]
            prev_ma30 = df_q['MA30'].iloc[-2]
            
            # 判断 MA30 长期趋势：至少连续10个季度 MA30 向上
            ma30_direction = df_q['MA30'].diff().iloc[-10:] 
            is_long_term_up = (ma30_direction > 0).all()
            
            if not is_long_term_up:
                continue

            # 定义区域
            status = "观察区"
            # 距离MA30的百分比
            dist = (curr_close - curr_ma30) / curr_ma30
            
            if curr_close < curr_ma30:
                status = "形态走坏(跌破)"
            elif 0 <= dist <= 0.05:
                status = "买入区(回踩/支撑)"
            elif 0.05 < dist <= 0.15:
                status = "关注区(临近)"
            else:
                status = "持股/高位"

            # 6. 获取估值数据 (PE, ROE等)
            # 使用 lg 接口获取估值快照
            try:
                indicator_df = ak.stock_a_indicator_lg(symbol=code)
                curr_pe = indicator_df['pe'].iloc[-1]
                pe_percentile = (indicator_df['pe'] < curr_pe).mean() * 100
            except:
                curr_pe, pe_percentile = np.nan, np.nan

            results.append({
                "代码": code,
                "名称": name,
                "当前价": curr_close,
                "30季均线": round(curr_ma30, 2),
                "偏离度(%)": round(dist * 100, 2),
                "形态状态": status,
                "当前PE": curr_pe,
                "PE历史分位(%)": round(pe_percentile, 2),
                "备注": "MA30连续10季向上"
            })
            
            # 防止请求过快被封IP
            # time.sleep(0.1) 

        except Exception as e:
            # print(f"错误: {code} - {e}")
            continue

    # 7. 生成报表
    report_df = pd.DataFrame(results)
    report_df.to_excel(f"A股季线形态分析_{datetime.now().strftime('%Y%m%d')}.xlsx", index=False)
    print("分析完成，报表已生成。")

if __name__ == "__main__":
    get_stock_analysis()
```

### 3. 报表逻辑说明

根据你的需求，我将选股逻辑细化为以下三个阈值：

| 状态 | 判定逻辑 | 含义 |
| :--- | :--- | :--- |
| **买入区** | `0 <= 股价 - MA30 <= 5%` | 股价刚好回落到 30 季均线附近，获得有力支撑。 |
| **关注区** | `5% < 股价 - MA30 <= 15%` | 股价正在向均线靠拢，可以开始研究基本面。 |
| **形态走坏** | `股价 < MA30` | 跌破长期生命线，可能意味着基本面发生了逻辑反转。 |
| **长期向上** | `MA30.diff() > 0` 且持续 10 季 | 确保这根均线本身的斜率是向上的，排除那些一直在低位横盘的“死鱼”。 |

### 4. 如何使用和优化

1.  **关于 ROE：** AkShare 的 `stock_a_indicator_lg` 主要提供 PE/PB 数据。如果需要高精度的 ROE（财报数据），建议调用 `ak.stock_financial_analysis_indicator_finance_em` 获取历年年报，提取 `净资产收益率`。
2.  **关于运行效率：** 全 A 股有 5000 多只，由于每只都要下载历史日线并合成季线，单线程运行可能需要 20-30 分钟。建议在脚本开头先筛选行业（如：只看中药、银行、白电）。
3.  **PE 历史百分比：** 代码中计算了该个股自 2015 年以来 PE 所处的百分位。如果百分位低于 20%，说明目前估值极低，配合“买入区”状态，安全边际极高。

**避坑指南：**
* **除权除息：** 脚本中使用了 `adjust="qfq"`（前复权），这对季线分析至关重要，否则会导致均线因分红送股而产生虚假的“断层”。
* **免费限流：** 如果频繁运行，接口可能会短暂限流。建议每天收盘后运行一次即可。

这个脚本生成的 Excel 报表你可以直接按“形态状态”和“偏离度”排序，重点关注那些**MA30斜率向上、股价回踩至MA30（偏离度<5%）、且PE百分位较低**的品种。