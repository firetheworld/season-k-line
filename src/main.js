/**
 * A 股季线形态分析脚本 (Node.js 版本)
 * 
 * 基于季度 K 线视角，筛选长期向上的股票：
 *   - 以 30 季均线 (MA30) 作为长期生命线
 *   - 要求 MA30 至少连续 10 个季度向上
 *   - 根据当前股价相对 MA30 的偏离度划分形态状态
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');

const projectRoot = path.dirname(__dirname);
const OUTPUT_DIR = path.join(projectRoot, 'output');
const CACHE_DIR = path.join(projectRoot, 'cache');

// ===================== 可配置参数 =====================
const START_DATE = "20150101";          // 历史数据起始日
const MIN_DAILY_BARS = 600;             // 最少日线数据量（不足则跳过）
const MIN_QUARTER_BARS = 40;            // 最少季线数据量
const MA_WINDOW = 30;                   // 季均线窗口（30 季）
const TREND_QUARTERS = 10;              // 要求 MA30 连续向上的季度数
const LIMIT = null;                     // 设置为整数则只跑前 N 只股票，null 跑全市场
const SLEEP_BETWEEN = 1000;             // 每只股票之间的休眠毫秒数，避免被限流

// 本地缓存：把全 A 股日线/名单缓存下来，命中缓存就不再调外网
const USE_CACHE = true;                 // 是否启用缓存
const CACHE_TTL_DAYS = 7;               // 缓存有效期（天）
// =====================================================

// 简单的 Excel 生成器（使用 SheetJS）
let XLSX;
try {
  XLSX = require('xlsx');
} catch (e) {
  console.log('请先安装 xlsx: npm install xlsx');
  process.exit(1);
}

/**
 * HTTP GET 请求
 */
function httpGet(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const lib = url.startsWith('https') ? https : http;
    
    const request = lib.get(url, { timeout: 30000 }, (response) => {
      // 处理重定向
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        httpGet(response.headers.location).then(resolve).catch(reject);
        return;
      }
      
      if (response.statusCode !== 200) {
        reject(new Error(`HTTP ${response.statusCode}`));
        return;
      }
      
      let data = '';
      response.on('data', chunk => data += chunk);
      response.on('end', () => resolve(data));
    });
    
    request.on('error', reject);
    request.on('timeout', () => {
      request.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

/**
 * 解析 CSV 数据
 */
function parseCSV(csvText) {
  const lines = csvText.trim().split('\n');
  if (lines.length < 2) return [];
  
  const headers = lines[0].split(',').map(h => h.trim().replace(/"/g, ''));
  const result = [];
  
  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split(',').map(v => v.trim().replace(/"/g, ''));
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx] || '';
    });
    result.push(row);
  }
  
  return result;
}

/**
 * 解析股票数据 (新浪格式)
 */
function parseSinaStockData(text) {
  try {
    // 新浪返回格式: var hq_str_sh600000="...";
    const match = text.match(/="([^"]+)"/);
    if (!match) return null;
    
    const data = match[1].split(',');
    if (data.length < 32) return null;
    
    // 返回格式: [日期, 开盘, 收盘, 最高, 最低, 成交量, ...]
    return {
      date: data[30],  // 日期
      close: parseFloat(data[3])  // 收盘价
    };
  } catch (e) {
    return null;
  }
}

/**
 * 给纯数字代码加 sh/sz/bj 前缀
 */
function withMarketPrefix(code) {
  code = code.toString().padStart(6, '0');
  if (['60', '68', '9', '11', '13', '5'].some(p => code.startsWith(p))) {
    return `sh${code}`;
  }
  if (['00', '30', '20'].some(p => code.startsWith(p))) {
    return `sz${code}`;
  }
  if (['4', '8'].some(p => code.startsWith(p))) {
    return `bj${code}`;
  }
  return code;
}

/**
 * 获取股票列表
 */
async function getStockList() {
  const cachePath = path.join(CACHE_DIR, 'stock_list.json');
  
  if (USE_CACHE && fs.existsSync(cachePath)) {
    const stats = fs.statSync(cachePath);
    const ageDays = (Date.now() - stats.mtimeMs) / (1000 * 60 * 60 * 24);
    if (ageDays < CACHE_TTL_DAYS) {
      try {
        return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      } catch (e) {}
    }
  }
  
  console.log('正在获取全A股名单...');
  
  // 使用东方财富接口获取股票列表
  const url = 'http://80.push2.eastmoney.com/api/qizhong/getdata';
  const params = new URLSearchParams({
    pid: 'gb_ah',
    page: '1',
    size: '5000',
    type: '2',
    token: '894050c76af8597a853f5b408b759f5d'
  });
  
  try {
    const html = await httpGet(`${url}?${params}`);
    // 尝试解析 JSON
    const data = JSON.parse(html);
    const stocks = data.data.map(item => ({
      code: item.c,
      name: item.n
    }));
    
    if (USE_CACHE) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify(stocks));
    }
    
    return stocks;
  } catch (e) {
    console.error('获取股票列表失败:', e.message);
    return [];
  }
}

/**
 * 获取日线数据 (多源回退)
 */
async function fetchDaily(code, startDate) {
  const endDate = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const fullSymbol = withMarketPrefix(code);
  
  // 1) 东方财富
  try {
    const url = `http://push2his.eastmoney.com/api/qt/stock/kline/get?fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&ut=bd1d9ddb04089700cf9c27f6f7426281&klt=101&fqt=1&beg=${startDate}&end=${endDate}&smplmt=${MIN_DAILY_BARS}&lmt=1000000&cb=jQuery&_=1&_dt=1&secid=${code.startsWith('6') ? '1.' : '0.'}${code}`;
    const text = await httpGet(url);
    const jsonMatch = text.match(/jQuery\((.*)\)/);
    if (jsonMatch) {
      const data = JSON.parse(jsonMatch[1]);
      if (data.data && data.data.klines) {
        const rows = data.data.klines.map(kline => {
          const parts = kline.split(',');
          return {
            date: parts[0],
            close: parseFloat(parts[2])
          };
        });
        if (rows.length > 0) return rows;
      }
    }
  } catch (e) {}
  
  // 2) 腾讯
  try {
    const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?_var=kline_dayqfq¶m=sh${fullSymbol},day,${startDate},${endDate},1000,qfq`;
    const text = await httpGet(url);
    const jsonMatch = text.match(/kline_dayqfq=(.*)/);
    if (jsonMatch) {
      const data = JSON.parse(jsonMatch[1]);
      if (data.data && data.data[fullSymbol] && data.data[fullSymbol].day) {
        const rows = data.data[fullSymbol].day.map(item => ({
          date: item[0],
          close: parseFloat(item[2])
        }));
        if (rows.length > 0) return rows;
      }
    }
  } catch (e) {}
  
  // 3) 新浪
  try {
    const url = `https://hq.sinajs.cn/list=sh${fullSymbol},sz${fullSymbol}`;
    const text = await httpGet(url);
    // 新浪单股票接口只返回今日数据，需要用历史接口
    // 这里简化处理，返回空
  } catch (e) {}
  
  return null;
}

/**
 * 获取带缓存的日线数据
 */
async function fetchDailyCached(code, startDate) {
  if (!USE_CACHE) {
    return { data: await fetchDaily(code, startDate), status: 'miss' };
  }
  
  const cachePath = path.join(CACHE_DIR, 'daily', `${code}.json`);
  
  // 检查缓存是否新鲜
  const isCacheFresh = () => {
    if (!fs.existsSync(cachePath)) return false;
    const stats = fs.statSync(cachePath);
    const ageDays = (Date.now() - stats.mtimeMs) / (1000 * 60 * 60 * 24);
    return ageDays < CACHE_TTL_DAYS;
  };
  
  if (!isCacheFresh()) {
    const data = await fetchDaily(code, startDate);
    if (data && data.length > 0) {
      fs.mkdirSync(path.join(CACHE_DIR, 'daily'), { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify(data));
    }
    return { data, status: 'miss' };
  }
  
  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (!cached || cached.length === 0) {
      return { data: cached, status: 'hit' };
    }
    
    const lastDate = new Date(cached[cached.length - 1].date);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    if (lastDate >= today) {
      return { data: cached, status: 'hit' };
    }
    
    // 增量获取
    const nextStart = new Date(lastDate);
    nextStart.setDate(nextStart.getDate() + 1);
    const nextStartStr = nextStart.toISOString().slice(0, 10).replace(/-/g, '');
    
    const delta = await fetchDaily(code, nextStartStr);
    if (!delta || delta.length === 0) {
      // 没新行，刷新 mtime
      fs.utimesSync(cachePath, new Date(), new Date());
      return { data: cached, status: 'hit' };
    }
    
    // 合并去重
    const merged = [...cached];
    for (const row of delta) {
      if (!merged.find(r => r.date === row.date)) {
        merged.push(row);
      }
    }
    merged.sort((a, b) => new Date(a.date) - new Date(b.date));
    
    fs.writeFileSync(cachePath, JSON.stringify(merged));
    return { data: merged, status: 'incremental' };
    
  } catch (e) {
    const data = await fetchDaily(code, startDate);
    return { data, status: 'miss' };
  }
}

/**
 * 计算移动平均线
 */
function calculateMA(data, window) {
  const result = [];
  for (let i = 0; i < data.length; i++) {
    if (i < window - 1) {
      result.push(null);
    } else {
      let sum = 0;
      for (let j = 0; j < window; j++) {
        sum += data[i - j].close;
      }
      result.push(sum / window);
    }
  }
  return result;
}

/**
 * 日线转季线 (取每季度最后一个交易日)
 */
function dailyToQuarterly(dailyData) {
  const quarterly = {};
  
  for (const row of dailyData) {
    const date = new Date(row.date);
    const year = date.getFullYear();
    // 季度: 1-3月=Q1, 4-6月=Q2, 7-9月=Q3, 10-12月=Q4
    const quarter = Math.floor(date.getMonth() / 3) + 1;
    const key = `${year}Q${quarter}`;
    
    if (!quarterly[key] || new Date(row.date) > new Date(quarterly[key].date)) {
      quarterly[key] = row;
    }
  }
  
  // 转换为数组并按时间排序
  return Object.values(quarterly).sort((a, b) => new Date(a.date) - new Date(b.date));
}

/**
 * 分类状态
 */
function classifyStatus(currClose, currMA30) {
  const dist = (currClose - currMA30) / currMA30;
  
  let status;
  if (currClose < currMA30) {
    status = '形态走坏(跌破)';
  } else if (dist <= 0.05) {
    status = '买入区(回踩/支撑)';
  } else if (dist <= 0.15) {
    status = '关注区(临近)';
  } else {
    status = '持股/高位';
  }
  
  return { status, dist };
}

/**
 * 主分析函数
 */
async function getStockAnalysis() {
  console.log('正在获取全A股个股名单（带本地缓存）...');
  
  let stockList = await getStockList();
  
  // 剔除ST、新股
  stockList = stockList.filter(s => 
    !/ST|N|C/i.test(s.name)
  );
  
  if (LIMIT !== null) {
    stockList = stockList.slice(0, LIMIT);
  }
  
  const results = [];
  const total = stockList.length;
  let cacheHits = 0;
  let cacheIncremental = 0;
  
  console.log(`开始分析 ${total} 只股票，由于季线计算涉及历史数据，请耐心等待...`);
  
  for (let i = 0; i < stockList.length; i++) {
    const { code, name } = stockList[i];
    
    if ((i + 1) % 50 === 0) {
      console.log(`  进度: ${i + 1}/${total}  (纯命中: ${cacheHits} / 增量: ${cacheIncremental})`);
    }
    
    try {
      const { data: dfDaily, status: cacheStatus } = await fetchDailyCached(code, START_DATE);
      
      if (cacheStatus === 'hit') cacheHits++;
      else if (cacheStatus === 'incremental') cacheIncremental++;
      
      if (!dfDaily || dfDaily.length < MIN_DAILY_BARS) continue;
      
      // 日线转季线
      const dfQ = dailyToQuarterly(dfDaily);
      
      if (dfQ.length < MIN_QUARTER_BARS) continue;
      
      // 计算 MA30
      const closes = dfQ.map(q => ({ close: q.close }));
      const ma30Values = calculateMA(closes, MA_WINDOW);
      
      const currClose = dfQ[dfQ.length - 1].close;
      const currMA30 = ma30Values[ma30Values.length - 1];
      
      if (currMA30 === null || isNaN(currMA30)) continue;
      
      // 判断 MA30 长期趋势
      const recentMA = ma30Values.slice(-TREND_QUARTERS);
      const isLongTermUp = recentMA.every((v, idx) => {
        if (v === null || isNaN(v)) return false;
        if (idx === 0) return true;
        return v > recentMA[idx - 1];
      });
      
      if (!isLongTermUp) continue;
      
      const { status, dist } = classifyStatus(currClose, currMA30);
      
      results.push({
        '代码': code,
        '名称': name,
        '当前价': currClose,
        '30季均线': Math.round(currMA30 * 100) / 100,
        '偏离度(%)': Math.round(dist * 10000) / 100,
        '形态状态': status,
        '当前PE': null,
        'PE历史分位(%)': null,
        '备注': `MA30连续${TREND_QUARTERS}季向上`
      });
      
      // 休眠控制
      if (SLEEP_BETWEEN > 0) {
        const sleepTime = cacheStatus === 'miss' ? SLEEP_BETWEEN : Math.min(SLEEP_BETWEEN, 500);
        await new Promise(resolve => setTimeout(resolve, sleepTime));
      }
      
    } catch (e) {
      // 单只股票失败不影响整体
      continue;
    }
  }
  
  // 排序
  results.sort((a, b) => {
    if (a['形态状态'] !== b['形态状态']) {
      return a['形态状态'].localeCompare(b['形态状态']);
    }
    return a['偏离度(%)'] - b['偏离度(%)'];
  });
  
  // 输出到 Excel
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }
  
  const outputFile = path.join(OUTPUT_DIR, `A股季线形态分析_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.xlsx`);
  
  const ws = XLSX.utils.json_to_sheet(results);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '季线分析');
  XLSX.writeFile(wb, outputFile);
  
  console.log(
    `分析完成，符合条件 ${results.length} 只，`
  );
  console.log(
    `纯命中 ${cacheHits}/${total}，增量 ${cacheIncremental}/${total}，`
  );
  console.log(`报表已生成: ${outputFile}`);
  
  return results;
}

// 运行
getStockAnalysis().catch(console.error);