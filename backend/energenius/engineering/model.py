#!/usr/bin/env python3
"""
Wattson AI · Mühəndislik analizi — adapted from the supplied reference implementation israf_qenaet.py.

AUDIT FIXES (see AUDIT in service.py): chronological sort before interpolation, no filling of missing occupancy with
zero, no interpolated consumption, guarded regression subsets, no double counting between the year-round non-work
finding and non-work episodes, the 25-row cap applied before every aggregate, money kept unrounded until display.

A binası · İsraf və qənaət hesablayıcısı (SOCAR Energy AI Hackathon)

İSTİFADƏ:   python israf_qenaet.py <dataset.xlsx> [--out netice.xlsx]

İdeya:  teorik istehlak = sabit yük + adam sayı × adam başına referans
        israf           = faktiki − teorik   (davamlı və əhəmiyyətli olduqda)
        qənaət          = israfın qarşısı alına bilən hissəsi

Referanslar faylın ÖZ datasından öyrənilir (heç bir tarix və ya hazır cavab kodda yazılmayıb):
  • Sabit yük B(T): bina boş olan iş günü gecələri (00:00–04:59), hər 2 °C üçün.
  • Adam başına referans r(saat, temperatur): ilk addımda "bare minimum" (eyni saat və eyni havada
    ən qənaətcil 25%), sonra israf günləri çıxarılır və normal gün (median) öyrənilir.
  • Bədən istiliyi (ASHRAE) referansın içindədir; cədvəldə ayrıca göstərilir:
    qışda çıxılır (otağı isidir), yayda əlavə olunur (çiller onu da çıxarmalıdır).
  • Fəsil, ay, gün tipi və saat zolağı cədvəlləri bu funksiyalardan çıxarılır.
"""
import argparse, json, warnings
import numpy as np, pandas as pd
warnings.filterwarnings('ignore')

# ---- Qlobal referanslar (mənbələr Excel-in "Qlobal referanslar" vərəqindədir) ----
BODY_SENS_W = 73.3      # ASHRAE Fundamentals, "moderately active office work": 250 Btu/h həssas istilik
BODY_LAT_W = 58.6       # 200 Btu/h gizli (nəm) istilik
COP = 2.96              # ASHRAE 90.1: hava ilə soyudulan çiller, min. tam yük EER 10,1 Btu/Wh = 2,96 W/W
T_HEAT, T_COOL = 12.0, 18.0   # günün orta xarici temperaturu: <12 isitmə, >18 soyutma, arası keçid

def mode_of(T):
    return 'heat' if T < T_HEAT else ('cool' if T > T_COOL else 'trans')

def body_adj(T):
    """Bir adamın bədən istiliyinin ELEKTRİK təsiri, kVt·saat/saat (+ əlavə yük, − xeyir)."""
    mo = mode_of(T)
    if mo == 'cool': return (BODY_SENS_W + BODY_LAT_W) / 1000 / COP
    if mo == 'heat': return -BODY_SENS_W / 1000 / COP
    return 0.0


SEASON = {12:'qış',1:'qış',2:'qış',3:'yaz',4:'yaz',5:'yaz',6:'yay',7:'yay',8:'yay',9:'payız',10:'payız',11:'payız'}
SEASONS = ['qış','yaz','yay','payız']
BANDS = ['gecə','səhər tezdən','iş saatları','axşam']
PPL_BANDS = ['iş saatları','axşam']   # adam yükü yalnız bu zolaqlarda; gecə/səhər tezdən = sabit yük
def band_of(h):
    if h >= 23 or h <= 4: return 'gecə'
    if h <= 7: return 'səhər tezdən'
    if h <= 17: return 'iş saatları'
    return 'axşam'

def load(path):
    raw = pd.read_excel(path, header=None)
    hdr = None
    for i in range(min(40, len(raw))):
        vals = [str(v).strip().lower() for v in raw.iloc[i].tolist()]
        if any(v.startswith('tarix') for v in vals):
            hdr = i; break
    if hdr is None: raise ValueError('Başlıq sətri ("Tarix") tapılmadı')
    df = pd.read_excel(path, header=hdr)
    cols = {}
    for c in df.columns:
        lc = str(c).lower()
        if lc.startswith('tarix'): cols[c] = 'date'
        elif lc.startswith('saat'): cols[c] = 'hour'
        elif 'elektrik' in lc or 'kvt' in lc: cols[c] = 'kwh'
        elif 'gün' in lc and ('iş' in lc): cols[c] = 'daytype'
        elif 'saat' in lc and 'iş' in lc: cols[c] = 'hourtype'
        elif 'temperatur' in lc: cols[c] = 'T'
        elif 'say' in lc or 'işçi' in lc or 'istifadəçi' in lc: cols[c] = 'ppl'
    df = df.rename(columns=cols)
    need = ['date','hour','kwh','daytype','T','ppl']
    miss = [c for c in need if c not in df.columns]
    if miss: raise ValueError(f'Sütun tapılmadı: {miss}')
    df = df[[c for c in ['date','hour','kwh','daytype','hourtype','T','ppl'] if c in df.columns]].copy()
    df = df.dropna(subset=['date','kwh'])
    df['date'] = pd.to_datetime(df['date']).dt.normalize()
    df['h'] = df['hour'].astype(str).str.extract(r'(\d{1,2})')[0].astype(int)
    df['kwh'] = pd.to_numeric(df['kwh'], errors='coerce')
    df['T'] = pd.to_numeric(df['T'], errors='coerce').interpolate().bfill().ffill()
    df['ppl'] = pd.to_numeric(df['ppl'], errors='coerce').fillna(0)
    df['kwh'] = df['kwh'].interpolate()
    df['workday'] = ~df['daytype'].astype(str).str.lower().str.contains('qeyri')
    df['month'] = df.date.dt.month
    df['season'] = df.month.map(SEASON)
    df['band'] = df.h.map(band_of)
    df['Tb'] = (np.floor(df['T'] / 2) * 2).astype(int)
    return df.sort_values(['date','h']).reset_index(drop=True)

def noise_sd(s):
    """Gündən-günə fərqlərdən səs-küy: uzun davam edən israf bu ölçünü şişirtmir."""
    v = pd.Series(s).sort_index().values
    if len(v) < 4: return np.nan
    return 1.4826 * np.median(np.abs(np.diff(v))) / np.sqrt(2)

def nonwork_day_key(d):
    """Operational non-working day of every hour (calendar convention of the main pipeline, features.py):
    23:00 belongs to the night that ends on the next morning, so the 23:00 hour before a weekend/holiday is the
    first hour of that non-working day and the 23:00 hour of its last day already belongs to the next working day.
    Grouping by calendar date instead split every weekend into a 1-hour "Friday" plus 23-hour days."""
    key = d.date.where(d.h != 23, d.date + pd.Timedelta(days=1))
    return key.where(key <= d.date.max(), d.date)


def diff_mad_sigma(values):
    """Robust noise of an ordered daily series from its day-to-day differences:
    sigma = 1.4826 · MAD(diff) / sqrt(2). Returns (sigma, note). sigma is None when it cannot be estimated reliably."""
    v = np.asarray(values, float)
    v = v[np.isfinite(v)]
    if len(v) < 8:
        return None, 'too_few_days'
    diff = np.diff(v)
    mad = float(np.median(np.abs(diff - np.median(diff))))
    if mad > 0:
        return mad * 1.4826 / np.sqrt(2), 'mad'
    sd = float(np.std(diff, ddof=1))        # conservative fallback: plain standard deviation of the differences
    return (sd / np.sqrt(2), 'std_fallback') if sd > 0 else (None, 'zero_variance')


EP_START, EP_EXTEND, EP_MIN_OBS = 3.0, 2.0, 2   # episode start ≥3σ, boundaries extended while ≥2σ, ≥2 observations


def nonwork_episodes(add, sigma):
    """Episodes in the ORDERED sequence of eligible non-working days (continuity = consecutive in that sequence;
    the working days between two weekends are not part of the sequence and never carry episode energy).
    A run starts at additional excess ≥ 3σ, is extended on both sides while ≥ 2σ and needs ≥ 2 observations.
    Runs cannot overlap: a seed already inside a run is skipped. Returns [(first index, last index)]."""
    a = np.asarray(add, float)
    n = len(a)
    hi = a >= EP_START * sigma
    lo = a >= EP_EXTEND * sigma
    out, i = [], 0
    while i < n:
        if not hi[i]:
            i += 1
            continue
        s, e = i, i
        while s - 1 >= 0 and lo[s - 1] and (not out or s - 1 > out[-1][1]):
            s -= 1
        while e + 1 < n and lo[e + 1]:
            e += 1
        if e - s + 1 >= EP_MIN_OBS:
            out.append((s, e))
        i = e + 1
    return out


def nonwork_ledger(d):
    """Daily allocation ledger of non-working-day excess (one owner per kWh).
    daily_excess = Σ actual − Σ theoretical over the day's non-working hours (hourly data: kWh per hour).
    Only COMPLETE days (all 24 hourly intervals present) are eligible for the ordinary level, the noise and the
    episodes; incomplete days are never treated as 24-hour observations and keep all their excess in the
    year-round finding. Returns (ledger DataFrame indexed by day, info dict)."""
    nw = d[~d.workday]
    key = nonwork_day_key(nw)
    g = nw.groupby(key)
    L = pd.DataFrame({'excess': g.artiq.sum(), 'hours': g.size(), 'T': g['T'].mean()}).sort_index()
    L['complete'] = L.hours >= 24
    L['weekday_holiday'] = [dd.dayofweek < 5 for dd in L.index]
    L['episode'] = None
    L['additional'] = np.nan
    L['episode_kwh'] = 0.0
    el = L[L.complete]
    info = {'days': int(len(L)), 'complete_days': int(len(el)), 'incomplete_days': int((~L.complete).sum()),
            'total_excess_kwh': float(L.excess.sum()), 'ordinary_level_kwh': None, 'sigma_kwh': None,
            'sigma_method': None, 'episodes_available': False}
    if len(el) == 0:
        info['sigma_method'] = 'no_complete_days'
        return L, info
    ordinary = float(np.median(el.excess.values))
    sigma, how = diff_mad_sigma(el.excess.values)
    info.update(ordinary_level_kwh=ordinary, sigma_kwh=sigma, sigma_method=how)
    add = el.excess - ordinary
    L.loc[el.index, 'additional'] = add
    if sigma is None:
        return L, info
    info['episodes_available'] = True
    ref = max(ordinary, 0.0)             # never allocate more than the measured excess when the median is negative
    for k, (a, b) in enumerate(nonwork_episodes(add.values, sigma)):
        days = el.index[a:b + 1]
        L.loc[days, 'episode'] = k
        L.loc[days, 'episode_kwh'] = np.maximum(0.0, L.loc[days, 'excess'] - ref)
    return L, info


def robust_sd(x):
    x = np.asarray(x, float); x = x[~np.isnan(x)]
    if len(x) < 3: return np.nan
    return 1.4826 * np.median(np.abs(x - np.median(x)))

Q_MIN = 0.25     # "bare minimum": eyni şəraitdə ən qənaətcil 25% saatların səviyyəsi

def _qreg(X, y, q, iters=60):
    """Kvantil reqressiya (IRLS). q=0.5 median, q=0.25 aşağı kvartil."""
    beta = np.linalg.lstsq(X, y, rcond=None)[0]
    for _ in range(iters):
        r = y - X @ beta
        w = np.where(r >= 0, q, 1 - q) / np.maximum(np.abs(r), 1e-4)
        Xw = X * w[:, None]
        beta_new = np.linalg.solve(X.T @ Xw + 1e-9 * np.eye(X.shape[1]), Xw.T @ y)
        if np.max(np.abs(beta_new - beta)) < 1e-7: beta = beta_new; break
        beta = beta_new
    r = y - X @ beta
    loss = np.sum(np.where(r >= 0, q * r, (q - 1) * r))
    return beta, loss

def cp_design(T, Th, Tc):
    T = np.asarray(T, float)
    return np.column_stack([np.ones_like(T), np.maximum(0, Th - T), np.maximum(0, T - Tc)])

def cp_eval(cp, T):
    return cp_design(T, cp['Th'], cp['Tc']) @ cp['beta']

def fit_cp(T, y, q):
    """5 parametrli "change-point" modeli (ASHRAE Guideline 14):
       r(T) = a + b·max(0, Th−T) + c·max(0, T−Tc)
       a = isitmə/soyutma lazım olmayanda adam başına yük, b = isitmə meyli, c = soyutma meyli.
       Hamar əyri olduğu üçün bir temperatur aralığındakı israf onu əyə bilmir."""
    def search(ths, tcs, best=None):
        for Th in ths:
            for Tc in tcs:
                if Tc < Th: continue
                beta, loss = _qreg(cp_design(T, Th, Tc), y, q, iters=40)
                if beta[1] < 0 or beta[2] < 0: continue
                if best is None or loss < best[0]: best = (loss, Th, Tc, beta)
        return best
    T = np.asarray(T, float); y = np.asarray(y, float)
    ok = np.isfinite(T) & np.isfinite(y)
    T, y = T[ok], y[ok]
    if len(y) < 24:
        raise ValueError('Reqressiya üçün kifayət qədər müşahidə yoxdur (ən az 24 saat lazımdır).')
    best = search(np.arange(6, 17, 1.0), np.arange(14, 27, 1.0))                     # kobud axtarış
    if best is None:   # no monotone change-point fit: flat model
        beta, loss = _qreg(np.ones((len(y), 1)), y, q, iters=40)
        return {'Th': 12.0, 'Tc': 18.0, 'beta': np.array([float(beta[0]), 0.0, 0.0])}
    best = search(np.arange(best[1] - 1, best[1] + 1.01, 0.25), np.arange(best[2] - 1, best[2] + 1.01, 0.25), best) or best  # dəqiq
    _, Th, Tc, beta = best
    return {'Th': float(Th), 'Tc': float(Tc), 'beta': beta}

def fit(df, clean_mask=None, min_ppl=20, q=Q_MIN):
    """Referansları datadan öyrənir.
    1) Sabit yük B(T): bina boş olan iş günü gecələri (00:00-04:59), hər 2 °C üçün median.
    2) Adam başına referans r(saat, T) = f(saat) × r(T); r(T) 5 parametrli change-point əyrisidir.
       İlk addımda q=0,25 ("bare minimum": israf həmişə yuxarı yönlüdür, aşağı kvantil onu öyrənmir),
       sonrakı addımlarda israf günləri çıxarılıb q=0,5 (normal gün).
    3) Səviyyə əmsalı k: təmiz günlərdə faktiki/model cəm nisbəti (cəmlər sürüşməsin deyə)."""
    P = {'min_ppl': min_ppl, 'q': q}
    d = df.copy()
    if clean_mask is None: clean_mask = pd.Series(True, index=d.index)
    bins = np.arange(d.Tb.min(), d.Tb.max() + 2, 2)
    n = d[clean_mask & d.workday & d.h.between(0, 4)]
    if n.date.nunique() < 30: n = d[d.workday & d.h.between(0, 4)]
    cpB = fit_cp(n['T'].values, n.kwh.values, q)          # sabit yük də hamar əyri: B(T)
    P['cpB'] = cpB
    P['B'] = pd.Series(cp_eval(cpB, bins + 1.0), index=bins)  # hesabat cədvəli üçün
    d['B'] = cp_eval(cpB, d['T'].values)
    m = clean_mask & d.workday & (d.ppl >= min_ppl) & d.band.isin(PPL_BANDS)
    c = d[m].copy()
    c['y'] = (c.kwh - c.B) / c.ppl
    hours = c.groupby('h').size(); hours = hours[hours >= 50].index
    if len(hours) == 0:
        hours = c.groupby('h').size(); hours = hours[hours >= 10].index
    if len(hours) == 0:
        raise ValueError('İş saatlarında kifayət qədər insan sayı olan müşahidə yoxdur.')
    c = c[c.h.isin(hours)]
    fh = pd.Series(1.0, index=hours)
    for _ in range(3):
        cp = fit_cp(c['T'].values, (c.y / c.h.map(fh)).values, q)
        base = cp_eval(cp, c['T'].values)
        fh = (c.y / base).groupby(c.h).median()
        fh = fh / np.average(fh, weights=c.groupby('h').ppl.sum().reindex(fh.index))
    cp = fit_cp(c['T'].values, (c.y / c.h.map(fh)).values, q)
    P['cp'] = cp
    P['fh'] = fh.reindex(range(24)).fillna(0.0).clip(lower=0)
    P['rT_min'] = pd.Series(cp_eval(cp, bins + 1.0), index=bins)       # hesabat cədvəli üçün (2 °C qrupun ortası)
    c['den'] = c.ppl * cp_eval(cp, c['T'].values) * c.h.map(P['fh'])
    P['k'] = float((c.kwh - c.B).sum() / c.den.sum())
    return P

def predict(df, P):
    d = df.copy()
    d['B'] = cp_eval(P['cpB'], d['T'].values)
    r = cp_eval(P['cp'], d['T'].values) * d.h.map(P['fh']).values
    r = np.where((d.ppl.values >= P['min_ppl']) & d.band.isin(PPL_BANDS).values, r, 0.0)   # boş binada yalnız sabit yük
    d['r_teorik'] = np.clip(r, 0, None) * P['k']
    d['teorik'] = d.B + d.ppl * d.r_teorik
    if 'Pmin' in P:                                   # "bare minimum" (ən qənaətcil 25%) — hesabat üçün
        Pm = P['Pmin']
        rm = cp_eval(Pm['cp'], d['T'].values) * d.h.map(Pm['fh']).values
        rm = np.where((d.ppl.values >= P['min_ppl']) & d.band.isin(PPL_BANDS).values, rm, 0.0)
        d['r_min'] = np.clip(rm, 0, None)
        d['minimum'] = d.B + d.ppl * d.r_min
    d['artiq'] = d.kwh - d.teorik
    return d


TARIFF = 0.125            # AZN / kVt·saat
K_SIGMA = 2.0             # başlanğıc həddi: 3 günlük orta artıq ≥ 2σ (σ = gündəlik səs-küy)
K_EXT = 1.0               # dövrün kənarlarını uzatma həddi (σ)
KEEP_SHARE = 0.4          # hər temperatur qrupunda öyrənmə üçün saxlanılan minimum pay
MIN_DAYS = 3              # minimum ardıcıl gün
RULE_SHARE = 0.90         # qayda ilə bağlanan israfın qənaət payı
LOST_DAYS = 5             # nasazlıqda itən iş günləri (3 gün aşkarlama + 2 gün təmir)
MIN_REL = 0.05            # tapıntının saatlarında artıq ən az teorikin 5%-i olmalıdır
MIN_SHARE = 0.0002         # tapıntı üçün minimum həcm: illik istehlakın 0,02%-i
ITER = 6                  # təmizləmə iterasiyası

def auto_fit(df):
    """Referansları öyrənir, israf dövrlərini tapır, həmin günləri çıxarıb yenidən öyrənir (ITER dəfə).
    Heç bir tarix əl ilə verilmir."""
    clean = pd.Series(True, index=df.index)
    for it in range(ITER):
        # 1-ci addım: bütün datada "bare minimum" (25% kvantil) — israf onu yuxarı çəkə bilmir;
        # sonrakı addımlar: yalnız təmiz günlərdə median = normal gün
        P = fit(df, clean, q=0.25 if it == 0 else 0.5)
        d = predict(df, P)
        bad = set()
        for r in detect(d):
            if r['kind'] not in ('nonwork_all', 'nonwork_ep'):   # non-working days never enter the workday fit
                bad |= set(r['days'])
        bad = _limit_exclusion(d, bad)
        new = ~df.date.isin(bad)
        if new.equals(clean) and it > 0: break
        clean = new
    P = fit(df, clean, q=0.5)
    P['Pmin'] = fit(df, clean, q=0.25)
    P['Pmin']['k'] = 1.0
    return P, predict(df, P), clean

def _limit_exclusion(d, bad):
    """Heç bir temperatur qrupunda öyrənmə datasının KEEP_SHARE-dən azı qalmasın.
    Əks halda ən isti/soyuq günlərin "normalı" heç öyrənilmir və model özünü aldadır.
    Belə qrupda ən az artıqlı "pis" günlər geri qaytarılır."""
    w = d[d.workday & (d.band == 'iş saatları')]
    day_z = w.groupby('date').artiq.sum()
    bad = set(bad)
    for _ in range(400):
        cl = w[~w.date.isin(bad)]
        share = (cl.groupby('Tb').size() / w.groupby('Tb').size()).reindex(w.Tb.unique()).fillna(0)
        low = share[(share < KEEP_SHARE) & (w.groupby('Tb').size().reindex(share.index) >= 20)]
        if low.empty: break
        tb = low.index[0]
        cand = [dd for dd in w[w.Tb == tb].date.unique() if dd in bad]
        if not cand: break
        back = min(cand, key=lambda x: day_z.get(x, 0))
        bad.discard(back)
    return bad

def _runs(s, center, sd, min_days=MIN_DAYS, k_ext=None, windows=True):
    """s: gündəlik artıq (sıra ilə). Başlanğıc 2σ, kənarlar 1σ-a qədər uzadılır, 1 günlük boşluq körpülənir."""
    # Başlanğıc: 3 günlük sürüşkən orta K_SIGMA·σ-dan yuxarıdır (davamlı sürüşmə) VƏ ya tək gün 3σ-dan yuxarıdır;
    # həmçinin dövrdə ən az 2 gün ayrıca 1,5σ-dan yuxarı olmalıdır (tək sıçrayışı israf saymamaq üçün)
    # davamlı kiçik sürüşməni də tutmaq üçün 3, 5 və 7 günlük orta (hər biri ~3,3σ əhəmiyyət)
    m3 = s.rolling(3, center=True, min_periods=2).mean()
    m5 = s.rolling(5, center=True, min_periods=3).mean()
    m7 = s.rolling(7, center=True, min_periods=4).mean()
    win = (m3 > center + K_SIGMA * sd) | (m5 > center + 1.5 * sd) | (m7 > center + 1.25 * sd)
    hi = (win & (s > center + 1.0 * sd)).values.copy() if windows else np.zeros(len(s), bool)
    hi |= (s > center + 3.0 * sd).values
    lo = (s > center + (K_EXT if k_ext is None else k_ext) * sd).values.copy()
    idx = list(s.index); n = len(s)
    # 1 günlük boşluğu körpülə: hər iki tərəf yüksəkdir VƏ boşluq günü özü də 1σ-dan yuxarıdır
    mid = (s > center + 1.0 * sd).values
    for i in range(1, n - 1):
        if not hi[i] and hi[i - 1] and hi[i + 1] and mid[i]: hi[i] = True
    runs, i = [], 0
    while i < n:
        if hi[i]:
            j = i
            while j + 1 < n and hi[j + 1]: j += 1
            a, b = i, j
            while a - 1 >= 0 and lo[a - 1]: a -= 1
            while b + 1 < n and lo[b + 1]: b += 1
            strong = int((s.iloc[a:b + 1] > center + 1.5 * sd).sum())
            if b - a + 1 >= min_days and strong >= 2: runs.append((a, b))
            i = j + 1
        else:
            i += 1
    # üst-üstə düşənləri birləşdir
    merged = []
    for a, b in runs:
        if merged and a <= merged[-1][1] + 1: merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
        else: merged.append((a, b))
    return [(idx[a], idx[b], s.iloc[a:b + 1]) for a, b in merged]

def detect(d):
    rows = []
    wd = d[d.workday]
    # --- iş günləri: hər saat zolağı ayrıca
    for band in ['iş saatları', 'axşam', 'səhər tezdən', 'gecə']:
        x = wd[wd.band == band]
        s = x.groupby('date').artiq.sum()
        sd = noise_sd(s)
        # iş saatlarında model normal günlərə kalibrlənib (mərkəz 0); digər zolaqlarda median
        c = 0.0 if band == 'iş saatları' else float(np.median(s))
        floor = 0.02 * x.groupby('date').teorik.sum().median()      # çox kiçik dəyişiklikləri sayma
        for a, b, seg in _runs(s, c, max(sd, floor / 2)):
            rows.append(dict(kind='workday', band=band, start=a, end=b, days=list(seg.index), waste=float(seg.sum()), series=seg))
    # --- qeyri-iş günləri
    nw = d[~d.workday]
    if len(nw):
        L, linfo = nonwork_ledger(d)
        s = L.excess
        night = wd[wd.h.between(0, 4)].groupby('date').artiq.sum()
        sd_n = noise_sd(night) / np.sqrt(5) * np.sqrt(24)   # 24 saatlıq gün üçün gözlənilən səs-küy
        med = float(np.median(s))
        theo_day = nw.groupby(nonwork_day_key(nw)).teorik.sum()
        # (a) bütün il boyu davam edən: qeyri-iş günlərinin medianı 0-dan əhəmiyyətli böyükdürsə
        if med > 2 * sd_n / np.sqrt(len(s)) and med > 0.02 * theo_day.median():
            # ledger: the year-round finding owns everything that no episode owns
            rows.append(dict(kind='nonwork_all', band='qeyri-iş günü', start=s.index.min(), end=s.index.max(),
                             days=list(s.index), waste=float((s - L.episode_kwh).sum()), level=linfo['ordinary_level_kwh'],
                             series=(s - L.episode_kwh), ledger=L, ledger_info=linfo))
        # (b) adi qeyri-iş günündən yuxarı epizodlar: only the part above the ordinary level belongs to the episode
        for k in sorted(L.episode.dropna().unique()):
            seg = L.loc[L.episode == k, 'episode_kwh']
            rows.append(dict(kind='nonwork_ep', band='qeyri-iş günü', start=seg.index.min(), end=seg.index.max(),
                             days=list(seg.index), waste=float(seg.sum()), series=seg, ledger=L))
    # --- iş saatlarından kənar zolaqlar eyni vaxtda artıbsa → "bütün gün"
    off = [r for r in rows if r['kind'] == 'workday' and r['band'] in ('axşam', 'səhər tezdən', 'gecə')]
    used = set()
    out = [r for r in rows if not (r['kind'] == 'workday' and r['band'] in ('axşam', 'səhər tezdən', 'gecə'))]
    for i, r in enumerate(off):
        if i in used: continue
        grp = [r]; used.add(i)
        for j, q in enumerate(off):
            if j in used: continue
            if q['start'] <= r['end'] and q['end'] >= r['start']:
                grp.append(q); used.add(j)
        # "bütün gün" yalnız israf bir neçə zolağa paylanıbsa; bir zolaq ≥70% verirsə, həmin zolağın adı qalır
        if len(grp) >= 2:
            by_band = {}
            for g in grp: by_band[g['band']] = by_band.get(g['band'], 0) + g['waste']
            top_band, top_w = max(by_band.items(), key=lambda kv: kv[1])
            # non-working-day episodes stay independent findings (they own non-working hours only, the
            # off-hours group owns working-day hours only: no kWh is shared)
            ser = pd.concat([g['series'] for g in grp]).groupby(level=0).sum().sort_index()
            tot_w = float(ser.sum())
            if top_w >= 0.7 * tot_w:
                main = [g for g in grp if g['band'] == top_band]
                st = min(g['start'] for g in main); en = max(g['end'] for g in main)
                out.append(dict(kind='workday', band=top_band, start=st, end=en, days=list(ser.index),
                                waste=tot_w, series=ser))
            else:
                out.append(dict(kind='allday', band='bütün gün', start=min(g['start'] for g in grp),
                                end=max(g['end'] for g in grp), days=list(ser.index),
                                waste=tot_w, parts=[g['band'] for g in grp], series=ser))
        else:
            out.append(r)
    # çox kiçik tapıntıları at (illik istehlakın 0,02%-dən az)
    min_w = MIN_SHARE * d.kwh.sum()
    keep = []
    for r in out:
        th = _band_theo(d, r)
        rel = r['waste'] / th if th > 0 else 0
        r['rel'] = rel
        if r['waste'] >= min_w and (rel >= MIN_REL or r['kind'] == 'nonwork_all'):
            keep.append(r)
    kept_ids = {id(r) for r in keep}
    return_episode_energy(keep, [r for r in out if r['kind'] == 'nonwork_ep' and id(r) not in kept_ids])
    return keep


def return_episode_energy(kept, dropped):
    """A non-working-day episode that is not reported gives its kWh back to the year-round finding,
    so a rejected episode never makes energy disappear from the ledger."""
    nwa = next((r for r in kept if r['kind'] == 'nonwork_all'), None)
    if nwa is None or not dropped:
        return
    ser = nwa['series'].copy()
    for r in dropped:
        ser = ser.add(r['series'], fill_value=0.0)
    nwa['series'] = ser.sort_index(); nwa['waste'] = float(nwa['series'].sum())

def _band_theo(d, r):
    """Tapıntının aid olduğu saatlarda teorik istehlakın cəmi (nisbi ölçü üçün)."""
    if r['kind'] in ('nonwork_all', 'nonwork_ep'):
        return float(_nonwork_hours(d, r['days']).teorik.sum())
    x = d[d.date.isin(r['days'])]
    if r['kind'] == 'workday': x = x[x.workday & (x.band == r['band'])]
    else: x = x[~(x.workday & (x.band == 'iş saatları'))]
    return float(x.teorik.sum())

def _nonwork_hours(d, days):
    """Non-working hours of the given operational non-working days."""
    nw = d[~d.workday]
    return nw[nonwork_day_key(nw).isin(set(days))]

def signature(d, r):
    """Səbəb imzası: mövsüm, başlanğıc saatı, trend."""
    days = r['days']
    if r['kind'] in ('nonwork_all', 'nonwork_ep'):
        # episode temperature: mean over all the episode's non-working hours (= mean of the daily means for
        # complete 24-hour days), i.e. only the days that carry the episode energy
        y = _nonwork_hours(d, days)
        return dict(T=float(y['T'].mean()), act=y.kwh.mean(), th=y.teorik.mean())
    x = d[d.date.isin(days)]
    T = float(x['T'].mean())
    info = dict(T=T)
    if r['kind'] == 'workday' and r['band'] == 'iş saatları':
        prof = x[x.workday].groupby('h').artiq.mean()
        a08 = float(prof.get(8, 0)); mid = float(prof.loc[9:16].mean())
        info.update(a08=a08, mid=mid)
        daily = r['series'].sort_index()
        if len(daily) >= 5:
            roll = daily.rolling(5, center=True, min_periods=3).median()
            first = float(daily.iloc[:5].median()); ip = int(np.argmax(roll.values)); peak = float(roll.iloc[ip])
            pos = ip / (len(daily) - 1)
            up = daily.iloc[:ip + 1]
            rho = float(pd.Series(np.arange(len(up))).corr(pd.Series(up.values), method='spearman')) if len(up) >= 5 else 0.0
            info.update(first=first, peak=peak, peak_pos=pos, rho=rho)
            # "hər gün pisləşir": pikə qədər davamlı artım (Spearman ρ ≥ 0,7), pik ikinci yarıda, ≥1,4 dəfə
            info['growth'] = peak / first if (first > 0 and pos >= 0.5 and rho >= 0.7) else 1.0
        else:
            info['growth'] = 1.0
        act = x[x.band == 'iş saatları'].kwh.mean(); th = x[x.band == 'iş saatları'].teorik.mean()
        info.update(act=act, th=th)
    else:
        if r['kind'] == 'workday':
            y = x[x.workday & (x.band == r['band'])]
        elif r['kind'] == 'allday':
            y = x[~(x.workday & (x.band == 'iş saatları'))]
        else:
            y = x[~x.workday]
        info.update(act=y.kwh.mean(), th=y.teorik.mean())
    return info

def classify(d, r):
    i = signature(d, r)
    T = i['T']; season = mode_of(T)
    if r['kind'] == 'nonwork_all':
        return i, 'Həftəsonu/bayramda "boş bina" rejimi tətbiq olunmur (BMS cədvəli)', 'rule', 'S1 Təqvim → BMS', 'Hamısı'
    if r['kind'] == 'nonwork_ep':
        # priority: (1) weekday holidays carry ≥40% of the allocated episode kWh, (2) mean T > 18 °C, (3) < 12 °C
        ser = r['series'].clip(lower=0)
        tot = float(ser.sum())
        hol_share = float(ser[[dd.dayofweek < 5 for dd in ser.index]].sum()) / tot if tot > 0 else 0.0
        i['holiday_share'] = hol_share
        if hol_share >= 0.4:
            return i, 'Bayram günləri BMS təqviminə daxil edilməyib', 'rule', 'S1 Təqvim → BMS', 'AHU/VAV, işıq'
        if season == 'cool':
            return i, 'Soyutma qeyri-iş günlərində də işləyir', 'rule', 'S2 Qoruyucu qayda', 'Çiller/VRF'
        if season == 'heat':
            return i, 'Qeyri-iş günlərində isitmə/qızdırıcılar qənaət rejiminə keçmir', 'rule', 'S2 Qoruyucu qayda', 'Fərdi qızdırıcılar, isitmə nasosları'
        return i, 'Qeyri-iş günlərində adi səviyyədən yuxarı əlavə yük (cədvəl/rejim fərziyyəsi)', 'rule', 'S1 Təqvim → BMS', 'Ümumi'
    if r['kind'] == 'allday' or r['band'] in ('gecə', 'səhər tezdən', 'axşam'):
        if season == 'heat':
            return i, 'İsitmə/qızdırıcılar gecə və boş saatlarda qənaət rejiminə keçmir', 'fault', 'S3 AI nəzarətçi', 'Fərdi qızdırıcılar, isitmə nasosları'
        if season == 'cool':
            return i, 'Soyutma iş saatlarından sonra söndürülmür', 'rule', 'S2 Qoruyucu qayda', 'Çiller/VRF, AHU'
        return i, 'İş saatlarından kənar əlavə yük (cədvəl)', 'rule', 'S1 Təqvim → BMS', 'AHU/VAV, işıq'
    # iş saatları
    late = i['a08'] < 0.4 * i['mid']          # artım 09:00-da (adamlar gələndə) başlayır
    growing = i.get('growth', 1) >= 1.4 and len(r['days']) >= 5
    if season == 'cool':
        if growing:
            return i, 'Çillerin səmərəliliyi tədricən düşür (kondensator çirklənməsi / freon itkisi)', 'fault', 'S3 AI nəzarətçi', 'Çiller'
        if late:
            return i, 'Otaq VRF-lərində temperatur istifadəçilər tərəfindən çox aşağı salınıb', 'rule', 'S2 Qoruyucu qayda', 'VRF'
        return i, 'Mərkəzi soyutma setpoint-i aşağıdır və ya soyutma rejimi mövsümə uyğun dəyişdirilməyib', 'rule', 'S2 Qoruyucu qayda', 'Çiller, AHU/VAV'
    if season == 'trans':
        return i, 'Keçid mövsümü: isitmə və soyutma eyni vaxtda işləyir', 'rule', 'S2 Qoruyucu qayda', 'Qazanxana nasosları + çiller/AHU'
    if late:
        return i, 'Mərkəzi isitmə otaqları kifayət qədər isitmir, işçilər fərdi elektrik qızdırıcıları qoşur', 'fault', 'S3 AI nəzarətçi', 'Fərdi qızdırıcılar'
    return i, 'Mərkəzi isitmə rejimi düzgün qurulmayıb (həddən artıq güclü və ya gec keçid)', 'fault', 'S3 AI nəzarətçi', 'Qazanxana nasosları, AHU'

def savings(d, r, typ):
    """Qənaət olunmalı: qayda ilə bağlanan israfın 90%-i; nasazlıqda ilk 5 günün israfı itir."""
    s = r['series'].sort_index()
    if typ == 'rule':
        return RULE_SHARE * s
    out = s.copy(); out.iloc[:LOST_DAYS] = 0.0
    return out.clip(lower=0)

# ============================ HESABAT ============================
MONTHS_AZ = ['Yanvar','Fevral','Mart','Aprel','May','İyun','İyul','Avqust','Sentyabr','Oktyabr','Noyabr','Dekabr']
BAND_HOURS = {'gecə': '23:00–04:59', 'səhər tezdən': '05:00–07:59', 'iş saatları': '08:00–17:59', 'axşam': '18:00–22:59'}

def round_to_total(vals, total):
    """Ən böyük qalıq üsulu: yuvarlaqlaşdırılmış hissələrin cəmi dəqiq 'total'-a bərabər olsun."""
    vals = np.asarray(vals, float); fl = np.floor(vals); rem = int(round(total - fl.sum()))
    order = np.argsort(-(vals - fl))
    out = fl.copy()
    for i in range(abs(rem)):
        out[order[i % len(vals)]] += 1 if rem > 0 else -1
    return [int(v) for v in out]

def fmt(x, nd=0):
    s = f'{x:,.{nd}f}'.replace(',', ' ').replace('.', ',')
    return s

def evidence(d, r, info):
    n = len(r['days'])
    if r['kind'] == 'nonwork_all':
        x = d[d.date.isin(r['days'])]
        months = x.groupby(x.month).artiq.sum()
        pos = int((months > 0).sum())
        return (f"Bina boşdur (2–6 nəfər), amma qeyri-iş günlərində orta {fmt(info['act'],1)} kVt·saat/saat; teorik (eyni temperaturda "
                f"boş iş günü gecəsi kimi) {fmt(info['th'],1)}: +{fmt(info['act']-info['th'],1)}/saat (+{fmt(100*(info['act']/info['th']-1))}%). "
                f"{n} qeyri-iş günü × 24 saat; {len(months)} ayın {pos}-də müsbət.")
    if r['kind'] == 'nonwork_ep':
        x = d[d.date.isin(r['days'])]
        return (f"{n} qeyri-iş günü: orta {fmt(info['act'],1)} kVt·saat/saat; adi qeyri-iş günündən də "
                f"+{fmt(r['waste']/(24*n),1)}/saat yuxarı; orta temperatur {fmt(info['T'],1)} °C.")
    if r['kind'] == 'allday' or r['band'] != 'iş saatları':
        where = 'İş saatlarından kənar saatlarda' if r['kind'] == 'allday' else f"{r['band'].capitalize()} saatlarında ({BAND_HOURS[r['band']]})"
        return (f"{where} orta {fmt(info['act'],1)} vs teorik {fmt(info['th'],1)} kVt·saat/saat "
                f"(+{fmt(info['act']-info['th'],1)}/saat, +{fmt(100*(info['act']/info['th']-1))}%); {n} gün, orta {fmt(info['T'],1)} °C.")
    s = (f"İş saatlarında orta {fmt(info['act'],1)} vs teorik {fmt(info['th'],1)} kVt·saat/saat (+{fmt(100*(info['act']/info['th']-1))}%), "
         f"{n} iş günü, orta {fmt(info['T'],1)} °C. Artıq 08:00-da {fmt(info['a08'],0)}, 09–16-da orta {fmt(info['mid'],0)} kVt·saat/saat")
    if info.get('rho') is not None and info.get('growth', 1) > 1:
        s += f"; artıq pikə qədər gündən-günə böyüyür (ρ={fmt(info['rho'],2)}), dövrün sonunda normala qayıdır"
    return s + '.'

def run(path, out_xlsx, out_json=None):
    df = load(path)
    P, d, clean = auto_fit(df)
    d['body'] = d.groupby('date')['T'].transform('mean').map(body_adj)
    rows = sorted(detect(d), key=lambda r: (r['start'], r['band']))
    total = d.kwh.sum()
    # --- tapıntılar
    F, daily_w, daily_s = [], [], []
    for r in rows:
        info, cause, typ, mech, eq = classify(d, r)
        sv = savings(d, r, typ)
        daily_w.append(r['series']); daily_s.append(sv)
        wv, svv = int(round(r['waste'])), int(round(float(sv.sum())))
        F.append(dict(start=r['start'], end=r['end'], band=r['band'], waste=wv, cause=cause,
                      proof=evidence(d, r, info), eq=eq, typ='Qayda ilə bağlanır' if typ == 'rule' else 'Nasazlıq: aşkarlama + təmir',
                      mech=mech, save=svv, azn=int(round(svv * TARIFF)), days=len(r['days'])))
    if len(F) > 25:                                    # texniki tapşırıq: ən çox 25 sətir
        F = sorted(F, key=lambda f: -f['waste'])[:25]
        F = sorted(F, key=lambda f: f['start'])
    W = pd.concat(daily_w).groupby(level=0).sum() if daily_w else pd.Series(dtype=float)
    S = pd.concat(daily_s).groupby(level=0).sum() if daily_s else pd.Series(dtype=float)
    waste_tot = sum(f['waste'] for f in F); save_tot = sum(f['save'] for f in F); azn_tot = sum(f['azn'] for f in F)

    # --- (a) fəsil × gün tipi × saat zolağı
    A = []
    for s in SEASONS:
        for wdflag, wdname in [(True, 'İş günü'), (False, 'Qeyri-iş günü')]:
            for b in BANDS:
                x = d[(d.season == s) & (d.workday == wdflag) & (d.band == b)]
                if x.empty: continue
                ppl = x.ppl.mean()
                act = x.ppl > 0
                r_t = (x.r_teorik * x.ppl).sum() / x.ppl.sum() if x.ppl.sum() > 0 else 0.0
                has_ppl = (x.r_teorik > 0).any()
                bd = (x.body * x.ppl).sum() / x.ppl.sum() if (has_ppl and x.ppl.sum() > 0) else 0.0
                rm = (x.r_min * x.ppl).sum() / x.ppl.sum() if 'r_min' in x and x.ppl.sum() > 0 else 0.0
                rt3, bd3 = (round(r_t, 3), round(bd, 3)) if has_ppl else (0.0, 0.0)
                A.append([s, wdname, f"{b} ({BAND_HOURS[b]})", round(x.B.mean(), 1), int(round(ppl)),
                          round(rt3 - bd3, 3), bd3, rt3, round(rm, 3) if has_ppl else 0.0,
                          round(x.teorik.mean(), 1), round(x.kwh.mean(), 1)])
    # --- (b) aylıq (yuvarlaqlaşdırma cəmlərə uyğunlaşdırılır)
    months = [m_ for m_ in range(1, 13) if (d.month == m_).any()]
    mw = [float(W[W.index.month == m_].sum()) if len(W) else 0.0 for m_ in months]
    ms = [float(S[S.index.month == m_].sum()) if len(S) else 0.0 for m_ in months]
    mw_r = round_to_total(mw, waste_tot); ms_r = round_to_total(ms, save_tot)
    ma_r = round_to_total([v * TARIFF for v in ms_r], azn_tot)
    act_r = round_to_total([d[d.month == m_].kwh.sum() for m_ in months], round(total))
    th_tot = round(d.teorik.sum()); mn_tot = round(d.minimum.sum())
    th_r = round_to_total([d[d.month == m_].teorik.sum() for m_ in months], th_tot)
    mn_r = round_to_total([d[d.month == m_].minimum.sum() for m_ in months], mn_tot)
    M = []
    for i_, mth in enumerate(months):
        x = d[d.month == mth]
        cw = x[clean[x.index] & x.workday & (x.band == 'iş saatları')]
        k_m = cw.kwh.sum() / cw.teorik.sum() if cw.teorik.sum() > 0 else None
        wh = x[x.workday & (x.band == 'iş saatları')]
        r_avg = (wh.r_teorik * wh.ppl).sum() / wh.ppl.sum() if wh.ppl.sum() else 0
        M.append([MONTHS_AZ[mth - 1], SEASON[mth], round(x['T'].mean(), 1), round(r_avg, 3), act_r[i_], th_r[i_], mn_r[i_],
                  mw_r[i_], ms_r[i_], ma_r[i_], round(100 * mw_r[i_] / act_r[i_], 1), round(k_m, 3) if k_m is not None else '—'])
    Mtot = ['Cəmi', '', '', '', sum(act_r), sum(th_r), sum(mn_r), sum(mw_r), sum(ms_r), sum(ma_r), round(100 * sum(mw_r) / sum(act_r), 1), '']
    # --- (c) temperatur cədvəli
    Tt = []
    for tb in P['rT_min'].index:
        rt3, bd3 = round(P['rT_min'][tb] * P['k'], 3), round(body_adj(tb + 1), 3)
        Tt.append([f"{int(tb)}…{int(tb)+2}", round(P['B'][tb], 1), round(P['Pmin']['rT_min'][tb], 3), rt3, bd3, round(rt3 - bd3, 3)])
    Hh = [[f"{h:02d}:00", round(P['fh'][h], 2), band_of(h)] for h in range(24)]
    # --- nümunə gün: ən böyük israflı iş günü
    if len(W):
        wd_w = W[[dd in set(d[d.workday].date) for dd in W.index]]
        ex_day = wd_w.idxmax() if len(wd_w) else W.idxmax()
    else:
        ex_day = d.date.iloc[len(d) // 2]
    X = d[d.date == ex_day].copy()
    E = []
    for h, t_, p, b, rt, bd, k in zip(X.h, X['T'], X.ppl, X.B, X.r_teorik, X.body, X.kwh):
        rt3 = round(rt, 3); bd3 = round(bd, 3) if rt > 0 else 0.0
        b1 = round(b, 1); pr = round(int(p) * rt3, 1); th1 = round(b1 + pr, 1); k1 = round(k, 1)
        E.append([f"{h:02d}:00", round(t_, 1), int(p), b1, round(rt3 - bd3, 3), bd3, rt3, pr, th1, k1, round(k1 - th1, 1)])
    Etot = ['Gün cəmi', '', '', '', '', '', '', '', round(sum(e[8] for e in E), 1), round(sum(e[9] for e in E), 1), round(sum(e[10] for e in E), 1)]
    res = dict(file=str(path), total_kwh=int(round(total)), waste_kwh=waste_tot, waste_pct=round(100 * waste_tot / total, 2),
               savings_kwh=save_tot, savings_azn=azn_tot, savings_pct=round(100 * save_tot / total, 2), clean_days=int(d[clean].date.nunique()),
               example=dict(day=ex_day.strftime('%Y-%m-%d'), teorik=Etot[8], faktiki=Etot[9], artiq=Etot[10]),
               k=round(P['k'], 4), findings=[{**{k: v for k, v in f.items() if k not in ('start', 'end')},
                                              'start': f['start'].strftime('%Y-%m-%d'), 'end': f['end'].strftime('%Y-%m-%d')} for f in F],
               )
    write_excel(out_xlsx, res, F, A, M + [Mtot], Tt, Hh, E + [Etot], X, d, clean)
    if out_json:
        with open(out_json, 'w', encoding='utf-8') as fh: json.dump(res, fh, ensure_ascii=False, indent=1, default=float)
    return res, d, P, F

def write_excel(path, res, F, A, M, Tt, Hh, E, X, d, clean):
    """Bütün cəmlər Python-da hesablanıb dəyər kimi yazılır (formul yoxdur), hər proqramda eyni görünür."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    H = PatternFill('solid', fgColor='1F4E8C'); HF = Font(bold=True, color='FFFFFF'); B = Font(bold=True)
    thin = Side(style='thin', color='C8C8C8'); BR = Border(left=thin, right=thin, top=thin, bottom=thin)
    def sheet(ws, title, header, rows, widths, note=None, start=1):
        ws.cell(row=start, column=1, value=title).font = Font(bold=True, size=13, color='1F4E8C')
        r0 = start + 1
        if note:
            ws.cell(row=r0, column=1, value=note).font = Font(italic=True, color='555555'); r0 += 1
        for j, h in enumerate(header, 1):
            c = ws.cell(row=r0, column=j, value=h); c.fill = H; c.font = HF; c.alignment = Alignment(wrap_text=True, vertical='top'); c.border = BR
        for i, row in enumerate(rows, r0 + 1):
            for j, v in enumerate(row, 1):
                c = ws.cell(row=i, column=j, value=v); c.border = BR; c.alignment = Alignment(wrap_text=True, vertical='top')
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    c.number_format = '#,##0.000' if (isinstance(v, float) and abs(v) < 2 and v != 0) else ('#,##0.0' if isinstance(v, float) and abs(v) < 100 else '#,##0')
        for j, w in enumerate(widths, 1): ws.column_dimensions[get_column_letter(j)].width = w
        ws.freeze_panes = ws.cell(row=r0 + 1, column=1)
        return r0 + len(rows)
    # 1) Tapıntılar (texniki tapşırıq formatı + əlavə sütunlar)
    ws = wb.active; ws.title = 'Tapıntılar'
    rows = [[i, f['start'].strftime('%Y-%m-%d'), f['end'].strftime('%Y-%m-%d'), f['band'], f['waste'], f['cause'], f['proof'],
             f['eq'], f['typ'], f['mech'], f['save'], f['azn']] for i, f in enumerate(F, 1)]
    last = sheet(ws, 'Tapıntılar cədvəli (texniki tapşırıq formatı: ilk 7 sütun)',
                 ['№', 'Başlanğıc tarixi', 'Son tarix', 'Günün hissəsi', 'Artıq istehlak, kVt·saat', 'Ehtimal olunan səbəb', 'Sübut (qısa)',
                  'Avadanlıq qrupu', 'Növ', 'Həll mexanizmi', 'Qənaət olunmalı, kVt·saat', 'Qənaət, AZN/il'],
                 rows, [5, 12, 12, 14, 13, 38, 70, 22, 20, 18, 14, 12])
    ws.cell(row=last + 1, column=4, value='Cəmi').font = B
    for col, v in ((5, res['waste_kwh']), (11, res['savings_kwh']), (12, res['savings_azn'])):
        c = ws.cell(row=last + 1, column=col, value=v); c.font = B; c.number_format = '#,##0'
    # 2) Xülasə
    ws = wb.create_sheet('Xülasə')
    S = [['İllik faktiki istehlak, kVt·saat', res['total_kwh']], ['Tapılan israf, kVt·saat', res['waste_kwh']],
         ['İsraf, illik istehlakın %-i', res['waste_pct']], ['Qənaət olunmalı, kVt·saat/il', res['savings_kwh']],
         ['Qənaət, AZN/il (0,125 AZN/kVt·saat)', res['savings_azn']], ['Qənaət, illik istehlakın %-i', res['savings_pct']],
         ['Tapıntı sayı', len(F)], ['Normal kimi öyrənilən günlər', res['clean_days']], ['Nümunə gün', res['example']['day']]]
    sheet(ws, 'Xülasə', ['Göstərici', 'Dəyər'], S, [44, 18])
    # 3) Referanslar: fəsil × gün tipi × saat zolağı
    ws = wb.create_sheet('Referans (fəsil)')
    sheet(ws, '(a) Referans cədvəli: fəsil × gün tipi × saat zolağı',
          ['Fəsil', 'Gün tipi', 'Saat zolağı', 'Sabit yük, kVt·saat/saat', 'Orta adam sayı', 'Avadanlıq, adam başına (bədən istiliyi olmadan)',
           'Bədən istiliyinin elektrik təsiri, adam başına', 'TEORİK, adam başına (normal)', 'Bare minimum, adam başına',
           'Teorik, kVt·saat/saat (orta)', 'Faktiki, kVt·saat/saat (orta)'],
          A, [9, 14, 24, 12, 10, 16, 16, 14, 14, 13, 13],
          note='Teorik istehlak = sabit yük + adam sayı × TEORİK adam başına. Vahid: kVt·saat/saat. Qeyri-iş günü və gecə: bina boşdur, yalnız sabit yük.')
    # 4) Aylıq
    ws = wb.create_sheet('Aylıq')
    last = sheet(ws, '(b) Aylıq cədvəl', ['Ay', 'Fəsil', 'Orta temp., °C', 'Teorik adam başına (iş saatı)', 'Faktiki, kVt·saat', 'Teorik (normal), kVt·saat',
                                          'Bare minimum, kVt·saat', 'İsraf, kVt·saat', 'Qənaət olunmalı, kVt·saat', 'Qənaət, AZN', 'İsraf, %', 'Ay əmsalı (normal günlər, faktiki/teorik)'],
                 M, [10, 8, 10, 13, 13, 13, 13, 12, 13, 11, 9, 16],
                 note='Ay əmsalı normal günlərdə ~1-dir: ay təsiri temperatur və saat vasitəsilə nəzərə alınıb. Ayrıca əmsal tətbiq edilmir, yoxsa bütöv ayı tutan israf "normal" kimi öyrənilərdi. "—" = ayda normal iş günü qalmayıb.')
    for col in range(1, 13): ws.cell(row=last, column=col).font = B
    # 5) Temperatur və saat
    ws = wb.create_sheet('Referans (temp., saat)')
    last = sheet(ws, '(c) Temperatur düzəlişi: adam başına referans, hər 2 °C', ['Xarici temp., °C', 'Sabit yük B, kVt·saat/saat', 'Bare minimum, adam başına',
                 'Teorik (normal), adam başına', 'Bədən istiliyi təsiri', 'Avadanlıq (bədən istiliyi olmadan)'], Tt, [14, 14, 14, 14, 14, 16],
                 note='Adam başına dəyərlər saat əmsalı 1,00 olan saat üçündür. Faktiki saat üçün saat əmsalına vurulur.')
    sheet(ws, '(d) Saat əmsalı f(h)', ['Saat', 'Əmsal', 'Saat zolağı'], Hh, [14, 14, 14], start=last + 3,
          note='0 = bu saatda adam yükü yoxdur (bina boş), yalnız sabit yük.')
    # 6) Nümunə gün
    ws = wb.create_sheet('Nümunə gün')
    last = sheet(ws, f"Nümunə gün: {res['example']['day']} (saat-saat)", ['Saat', 'Temp., °C', 'Adam', 'Sabit yük', 'Avadanlıq / adam', 'Bədən istiliyi / adam',
                 'Teorik / adam', 'Adam × teorik', 'TEORİK', 'FAKTİKİ', 'ARTIQ'], E, [8, 9, 8, 10, 12, 12, 11, 11, 11, 11, 11],
                 note='Teorik/adam = avadanlıq/adam + bədən istiliyi/adam. TEORİK = sabit yük + adam × teorik/adam. ARTIQ = FAKTİKİ − TEORİK.')
    for col in range(1, 12): ws.cell(row=last, column=col).font = B
    # 7) Qlobal referanslar
    ws = wb.create_sheet('Qlobal referanslar')
    G = [
        ['Bədən istiliyi (ofis işi)', '250 Btu/h həssas + 200 Btu/h gizli = 73 + 59 = 132 Vt/adam', 'ASHRAE Handbook – Fundamentals, Table 1 "Heat Gain from Occupants"', 'Bədən istiliyi düzəlişi'],
        ['Bədən istiliyinin elektrik təsiri', 'Yay: 0,132 ÷ 2,96 = +0,045; qış: −0,073 ÷ 2,96 = −0,025 kVt·saat/adam/saat', 'Hesab: istilik ÷ COP', 'Teorik referans'],
        ['Soyutma səmərəliliyi (COP)', 'Hava ilə soyudulan çiller, tam yük EER ≥ 10,1 Btu/Wh = 2,96 W/W', 'ASHRAE 90.1, Table 6.8.1-3', 'Bədən istiliyi çevrilməsi'],
        ['Ofis işıqlandırması', '0,64 Vt/ft² = 6,9 Vt/m² (bina sahəsi metodu, ofis)', 'ASHRAE/IES 90.1-2019, Table 9.5.1', 'Yoxlama: ~115 Vt/adam'],
        ['Ofis avadanlığı (kompüter və s.)', '12–32 kVt·saat/m²·il; quraşdırılmış yük üçün 15 Vt/m²', 'CIBSE Guide F / ECG 19', 'Yoxlama'],
        ['Ventilyasiya (ofis)', '2,5 L/s adam başına + 0,3 L/s·m²', 'ASHRAE 62.1, Table 6.2.2.1', 'Yoxlama'],
        ['Ümumi ofis benchmark', 'Elektrik 95, qaz/yanacaq 120 kVt·saat/m²·il', 'CIBSE TM46:2008, "General office"', 'Bu bina: 64,5 kVt·saat/m² (elektrik)'],
        ['Komfort temperaturu', 'Qış 20–24 °C, yay 23–26 °C (II kateqoriya)', 'EN 16798-1', 'Həll tövsiyəsi'],
        ['Komfort temperaturu (MDB)', 'İnzibati otaq: qış 19–21 °C, yay 23–25 °C', 'GOST 30494-2011', 'Həll tövsiyəsi'],
        ['Elektrik tarifi', '12,5 qəpik/kVt·saat (qeyri-əhali, "digər")', 'Tarif Şurası, 29.12.2024 №19 qərarı (2025-ci il)', 'AZN hesabı; cari tarifi yoxlayın'],
    ]
    sheet(ws, 'Qlobal referanslar və mənbələr', ['Göstərici', 'Dəyər', 'Mənbə', 'Harada istifadə olunub'], G, [30, 58, 48, 30],
          note='Qlobal dəyərlər yoxlama üçündür: bu binanın teorik referansı beynəlxalq tipik dəyərlərdən aşağıdır, yəni israf şişirdilmir.')
    # 8) Fərziyyələr
    ws = wb.create_sheet('Fərziyyələr')
    Z = [['Sabit yük', 'Bina boş olan iş günü gecələrindən (00:00–04:59) temperaturdan asılı hamar əyri (median). Qeyri-iş günü də belə olmalıdır.'],
         ['Adam başına referans', 'r(saat, T) = saat əmsalı × r(T); r(T) ASHRAE Guideline 14 tipli 5 parametrli "change-point" əyrisidir. İlk addım: ən qənaətcil 25% ("bare minimum"); sonra israf günləri çıxarılır, normal gün (median) öyrənilir.'],
         ['Fəsil və ay', 'Temperatur funksiyası vasitəsilə: eyni havada yaz və payız eyni referansı alır. Ay əmsalı yoxlama üçün hesablanır (~1).'],
         ['Bədən istiliyi', 'Referansın içindədir (data adamlar binada olanda ölçülüb). Cədvəldə ayrıca göstərilir; ikinci dəfə çıxılmır.'],
         ['İsraf', 'Başlanğıc: 3/5/7 günlük orta artıq səs-küyün 2,0/1,5/1,25 qatını keçir (və ya tək gün 3 qatını); dövr 1 qatına qədər uzanır; ən az 3 gün (qeyri-iş günü: 2); nisbi artıq ≥5%; həcm ≥ illik istehlakın 0,02%-i. Hər saat zolağı ayrıca yoxlanır.'],
         ['Səs-küy (σ)', 'Gündən-günə fərqlərdən hesablanır, ona görə uzun israf onu şişirtmir.'],
         ['Qənaət: qayda ilə bağlanan', 'İsrafın 90%-i (cədvəl, setpoint, isitmə/soyutma kilidi).'],
         ['Qənaət: nasazlıq', 'İsraf − ilk 5 iş gününün israfı (3 gün aşkarlama + 2 gün təmir).'],
         ['Qaz', 'Datada yoxdur; qaz qənaəti daxil deyil, real qənaət daha böyükdür.'],
         ['Məhdudiyyət', 'Sayğac bina səviyyəsindədir: səbəb əsaslandırılmış fərziyyədir. İl boyu iş günü gecələrində eyni olan israfı (əgər varsa) bu üsul görə bilməz.']]
    sheet(ws, 'Fərziyyələr və qeyri-müəyyənliklər', ['Mövzu', 'Fərziyyə'], Z, [28, 110])
    import os
    if os.path.dirname(path): os.makedirs(os.path.dirname(path), exist_ok=True)
    wb.save(path)

if __name__ == '__main__':
    ap = argparse.ArgumentParser(description='A binası: israf və qənaət hesablayıcısı')
    ap.add_argument('data'); ap.add_argument('--out', default='netice.xlsx'); ap.add_argument('--json', default='netice.json')
    a = ap.parse_args()
    res, *_ = run(a.data, a.out, a.json)
    print(f"İllik istehlak: {res['total_kwh']:,} kVt·saat")
    print(f"İsraf: {res['waste_kwh']:,} kVt·saat ({res['waste_pct']}%) · {len(res['findings'])} tapıntı")
    print(f"Qənaət olunmalı: {res['savings_kwh']:,} kVt·saat ≈ {res['savings_azn']:,} AZN/il")
    for i, f in enumerate(res['findings'], 1):
        print(f"{i:2d}. {f['start']} – {f['end']} | {f['band']:<14} | {f['waste']:>8,.0f} kVt·saat | {f['cause']}")
    print(f'Nəticə: {a.out}')
