import sys, json; sys.path.insert(0, r'C:\Users\Ali\Desktop\energenius\backend')
import warnings; warnings.filterwarnings('ignore')
from energenius.config import *; from energenius.ingest import ingest; from energenius.preprocess import clean
from energenius.features import build_features; from energenius.validation import run_synthetic
only=[int(x) for x in sys.argv[1].split(',')] if len(sys.argv)>1 else None
b=BuildingConfig()
f=build_features(clean(ingest(open(r'..\data\samples\Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx','rb').read(),'x.xlsx'),b).frame,b)
v=run_synthetic(f,12,only=only)
for s in v['scenarios']:
    print('--- scen',s['scenario'],'P',round(s['precision'],2),'R',round(s['recall'],2),'E30',round(s['energy_within_30'],2))
    for t in s['truths']: print('  T',t['type'],t['start'],t['end'],t['daypart'],round(t['excess']))
    for p in s['predicted']: print('  P',p['start'],p['end'],p['daypart'],round(p['excess_kwh']),p['confidence'])
    for p in s.get('candidates',[]): print('  c',p)
print(json.dumps(v['aggregate'])); print(json.dumps(v['recall_by_type'],ensure_ascii=False))
if only is None: json.dump(v,open(r'..\outputs\synthetic_validation.json','w',encoding='utf-8'),ensure_ascii=False,default=str,indent=1)
