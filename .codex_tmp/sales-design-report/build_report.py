from pathlib import Path
from shutil import copy2
from zipfile import ZipFile, ZIP_DEFLATED
from io import BytesIO

from PIL import Image, ImageDraw, ImageFont
from docx import Document
from docx.oxml.ns import qn

BASE = Path('/Users/youyue/Documents/谷子寄售/.codex_tmp/sales-design-report')
REF = Path('/Users/youyue/.codex/plugins/cache/openai-curated-remote/openai-templates/0.1.0/skills/artifact-template-design-report/assets/reference.docx')
OUT = Path('/Users/youyue/Documents/谷子寄售/销售数据页面设计报告.docx')
MOCK = BASE / 'sales-page-concept.png'

FONT = '/System/Library/Fonts/STHeiti Medium.ttc'
FONT_LIGHT = '/System/Library/Fonts/STHeiti Light.ttc'

def f(size, bold=False):
    return ImageFont.truetype(FONT if bold else FONT_LIGHT, size)

def rounded(draw, box, radius, fill, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)

def text(draw, xy, value, size, fill='#151A30', bold=False, anchor=None):
    draw.text(xy, value, font=f(size, bold), fill=fill, anchor=anchor)

def metric(draw, box, icon, label, value, tint, accent):
    x1,y1,x2,y2=box
    rounded(draw, box, 22, tint)
    rounded(draw, (x1+18,y1+20,x1+60,y1+62), 21, '#FFFFFF')
    text(draw,(x1+39,y1+41),icon,20,accent,True,'mm')
    text(draw,(x1+76,y1+23),label,18,'#40475E',True)
    text(draw,(x1+76,y1+57),value,30,'#171B31',True)

def build_mock():
    im=Image.new('RGB',(1000,1160),'#F4F7FB')
    d=ImageDraw.Draw(im)
    # phone-like page shell
    rounded(d,(70,35,930,1125),48,'#F7F9FD',outline='#DCE6F3',width=2)
    text(d,(120,90),'‹',52,'#26344F')
    text(d,(500,91),'销售数据',34,'#151A30',True,'mm')
    rounded(d,(810,66,875,114),24,'#FFFFFF',outline='#D9DFEA',width=2)
    text(d,(842,89),'···',23,'#151A30',True,'mm')
    # filter band
    rounded(d,(105,145,895,225),24,'#FFFFFF',outline='#CFE5F7',width=2)
    text(d,(135,168),'统计周期',17,'#7B849B')
    text(d,(135,200),'近30天',24,'#20263B',True)
    text(d,(780,185),'全部渠道⌄',19,'#5A4BE7',True,'mm')
    # hero
    rounded(d,(105,245,895,390),28,'#F3EEFF',outline='#D9CFFF',width=2)
    text(d,(140,280),'实际到账',20,'#625A79')
    text(d,(140,337),'¥ 12,916.00',42,'#2B2153',True)
    rounded(d,(650,275,855,335),30,'#FFFFFF')
    text(d,(752,305),'较上期  +12.8%',19,'#27B77A',True,'mm')
    # metrics
    metric(d,(105,410,355,515),'件','成交商品','188','#EEF8FF','#358CEB')
    metric(d,(375,410,625,515),'¥','成交总额','¥16,145','#F3F0FF','#7555E8')
    metric(d,(645,410,895,515),'%','平台抽成','¥3,229','#FFF4F4','#FF5964')
    # trend chart
    rounded(d,(105,535,895,795),28,'#FFFFFF',outline='#CFE5F7',width=2)
    text(d,(140,570),'销售趋势',25,'#20263B',True)
    text(d,(855,573),'日  周  月',17,'#7065E9',True,'ra')
    for y in [630,685,740]: d.line((145,y,855,y),fill='#EDF1F7',width=2)
    pts=[(145,720),(225,690),(305,705),(385,650),(465,670),(545,610),(625,635),(705,585),(785,605),(855,560)]
    d.line(pts,fill='#7864EF',width=7,joint='curve')
    for x,y in pts: d.ellipse((x-6,y-6,x+6,y+6),fill='#FFFFFF',outline='#7864EF',width=4)
    text(d,(145,760),'06/08',15,'#949CB0')
    text(d,(500,760),'06/22',15,'#949CB0','', 'mm')
    text(d,(855,760),'07/07',15,'#949CB0',anchor='ra')
    # bottom modules
    rounded(d,(105,815,490,970),26,'#FFFFFF',outline='#CFE5F7',width=2)
    text(d,(140,850),'订单状态',23,'#20263B',True)
    text(d,(140,895),'待结算',17,'#747D93')
    text(d,(140,935),'25 件',28,'#FF8C52',True)
    text(d,(350,895),'退款/售后',17,'#747D93')
    text(d,(350,935),'4 件',28,'#795EEA',True)
    rounded(d,(510,815,895,970),26,'#FFFFFF',outline='#CFE5F7',width=2)
    text(d,(545,850),'渠道构成',23,'#20263B',True)
    for i,(name,pct,c) in enumerate([('寄售商品','72%','#745BEB'),('自营商品','28%','#66CDA5')]):
        yy=895+i*42;text(d,(545,yy),name,17,'#626A80');rounded(d,(665,yy+3,840,yy+19),8,'#EEF1F6');rounded(d,(665,yy+3,665+175*int(pct[:-1])//100,yy+19),8,c);text(d,(855,yy),pct,16,'#30364B',True,'ra')
    rounded(d,(105,995,895,1075),24,'#F7F2FF')
    text(d,(145,1035),'查看订单明细',22,'#372D58',True,'lm')
    text(d,(855,1035),'›',32,'#7864EF',True,'rm')
    im.save(MOCK)

def set_para(p, value):
    # retain paragraph style; replace visible runs
    for r in p.runs:
        r.text=''
    run=p.add_run(value)
    run.font.name='Arial Unicode MS'
    run._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), 'Arial Unicode MS')

def apply_cjk_fonts(doc):
    def fix_paragraph(p):
        for run in p.runs:
            if any('\u3400' <= ch <= '\u9fff' for ch in run.text):
                run.font.name='Arial Unicode MS'
                run._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), 'Arial Unicode MS')
    for p in doc.paragraphs: fix_paragraph(p)
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for p in cell.paragraphs: fix_paragraph(p)
    for sec in doc.sections:
        for p in sec.header.paragraphs: fix_paragraph(p)
        for p in sec.footer.paragraphs: fix_paragraph(p)

def replace_cover_image(docx_path):
    doc=Document(docx_path)
    shape=doc.inline_shapes[0]
    rid=shape._inline.graphic.graphicData.pic.blipFill.blip.embed
    part=doc.part.related_parts[rid]
    target='word/' + str(part.partname).lstrip('/').split('word/',1)[-1]
    img=Image.open(MOCK).convert('RGB')
    # cover slot is landscape; crop a representative central view
    crop=img.crop((70,35,930,880)).resize((1200,1180))
    buf=BytesIO(); crop.save(buf,format='JPEG',quality=92)
    tmp=docx_path.with_suffix('.tmp.docx')
    with ZipFile(docx_path,'r') as zin, ZipFile(tmp,'w',ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data=buf.getvalue() if item.filename==target else zin.read(item.filename)
            zout.writestr(item,data)
    tmp.replace(docx_path)

build_mock()
copy2(REF,OUT)
d=Document(OUT)

repl={
2:'销售数据页面设计',
7:'本方案面向谷子寄售业务的移动端销售数据页。页面目标是让运营者在一次滑动内完成三件事：确认到账结果、判断趋势变化、定位需要处理的订单。视觉沿用参考图的浅灰页面底、淡蓝描边白卡、紫色主强调与低饱和彩色指标块。',
8:'本交付仅定义页面结构、视觉语言、交互与状态，不包含接口、前端实现或真实经营数据。文中所有金额、件数与比例均为展示布局的示例值。',
10:'首屏优先展示筛选条件、实际到账、成交商品数、成交总额与平台抽成。',
11:'第二层用折线趋势回答“销售在变好还是变差”，并支持日／周／月粒度切换。',
12:'第三层聚合待结算、退款售后、渠道构成，并提供进入订单明细的明确入口。',
14:'用户从“用户详情—销售数据分析”进入本页。默认继承该用户范围，并显示近30天、全部渠道。页面顶部保留返回、标题和更多操作，符合参考图中的小程序导航习惯。',
15:'信息顺序采用“结果 → 原因 → 行动”：先看到账与关键指标，再看趋势和构成，最后进入订单明细处理问题。这样既服务快速扫读，也保留进一步追踪的路径。',
17:'参考图最值得继承的是清晰的卡片分区、柔和的辅助色和稳定的左右对齐。销售页在此基础上提升数字层级，并减少过多入口，避免数据页面变成菜单集合。',
19:'移动端单列纵向布局；页面安全边距16px，卡片间距12px，卡片圆角14px。顶部筛选为一张紧凑卡，金额总览作为视觉焦点，其后是三项核心指标、趋势图与待办模块。',
21:'数值统一使用更高字重和等宽感强的数字样式；紫色仅用于主曲线、选中态和关键跳转。绿色表达正向变化，橙色用于待处理，红色仅用于退款或异常，避免颜色含义混乱。',
23:'关键结论：销售数据页的首要任务不是展示尽可能多的数据，而是把“到账多少、为什么变化、下一步处理什么”组织成一条可扫读的决策路径。',
26:'相比参考页，本页减少账户型信息与管理入口，增加时间／渠道筛选、趋势对比和订单状态。所有卡片继续使用浅蓝描边以维持产品一致性，但主金额区采用淡紫底提升焦点。',
28:'建议以一个主页面完成首版设计评审，并同时定义详情跳转与状态规范。上线前需要产品、运营与财务共同确认指标口径，尤其是成交总额、平台抽成、退款和实际到账的时间归属。',
29:'确认指标口径。明确支付时间、结算时间与退款冲销规则；筛选变化时，所有卡片和图表保持同一数据范围。',
30:'完善状态设计。加载中使用骨架屏；无数据时保留筛选并给出解释；接口失败时卡片原位展示重试；金额不可见时显示“—”而不是0。',
31:'安排可用性评审。重点观察用户能否在5秒内找到实际到账、识别趋势方向，并进入待结算订单。',
33:'本页以“单一主结论 + 三项核心指标 + 一张趋势图 + 两个行动模块”为容量上限。后续若增加排行、SKU或活动分析，应进入二级分析页，而不是继续挤压首屏。',
34:'交互上，周期和渠道筛选使用底部弹层；趋势图支持点按查看当日数值；指标卡只在存在稳定明细口径时可点击。',
37:'色彩：页面底 #F4F7FB；卡片 #FFFFFF；描边 #CFE5F7；主紫 #7864EF；正向绿 #27B77A；提醒橙 #FF8C52；正文 #20263B；次级文字 #7B849B。',
38:'布局：左右安全边距16px；卡片内边距16px；区块间距12px；主卡圆角14px；指标块圆角12px。数字建议20–24px／600，区块标题17px／600，辅助说明12–13px。',
40:'输入来源：用户提供的“用户详情”页面截图，仅用于视觉风格分析。',
41:'页面范围：销售数据总览；不包含用户管理、商品管理、结算规则配置与开发实现。',
42:'待确认：真实指标定义、渠道枚举、时区、币种、退款计入逻辑、数据刷新频率。',
43:'验收建议：设计评审时使用真实极值样本验证长数字、零数据、负增长与异常状态。',
45:'说明：本报告中的销售数值均为界面排版示例，不代表真实业务表现。'
}
repl.update({
2:'Sales data page design',
7:'A mobile sales overview for a collectibles consignment business. The page helps an operator answer three questions in one scroll: how much was received, what changed, and which orders need attention. The visual language follows the supplied reference: a cool-gray canvas, white cards with pale-blue outlines, purple emphasis, and soft status tints.',
8:'Scope is limited to page structure, visual direction, interaction, and UI states. It excludes APIs, front-end implementation, and verified operating data. Every number shown is a layout example.',
10:'The first screen prioritizes filters, net received, items sold, gross sales, and platform commission.',
11:'The second layer uses a trend chart to show direction, with day, week, and month granularity.',
12:'The final layer groups pending settlement, refund or support cases, channel mix, and a clear route to order details.',
14:'Entry point: User details > Sales analytics. The page inherits the selected user, defaults to the last 30 days and all channels, and retains the mini-app navigation pattern seen in the reference.',
15:'The reading order is Result > Reason > Action. Users see the financial outcome first, then trend and composition, then the orders that require follow-up.',
17:'The reference succeeds through card-based grouping, restrained color, and stable left-right alignment. The sales page keeps those qualities while increasing numeric hierarchy and reducing menu-like links.',
19:'Use a single mobile column with 16 px safe margins, 12 px section gaps, and 14 px card radii. Stack: filter card, highlighted net-received card, three core metrics, trend chart, and action modules.',
21:'Use heavier, tabular-feeling numerals. Purple is reserved for the primary curve, selected states, and key navigation. Green means positive movement, orange means pending work, and red is limited to refunds or exceptions.',
23:'Key takeaway. The page should not maximize data density; it should turn net received, change drivers, and the next operational action into one scannable decision path.',
26:'Compared with the reference, this page removes account-management content and adds time or channel filters, period comparison, trend, and order status. Pale-blue card outlines preserve product consistency; a lavender hero card creates focus.',
28:'Review one primary page together with its drill-down and state rules. Product, operations, and finance should confirm metric definitions before implementation, especially gross sales, commission, refunds, and net received.',
29:'Confirm metric rules. Define payment time, settlement time, and refund reversal logic. Every card and chart must share the active filter scope.',
30:'Design system states. Use skeleton loading; preserve filters in empty states; show inline retry on failure; use an em dash, not zero, when a value is unavailable.',
31:'Run usability review. Verify that users can find net received, identify trend direction, and open pending-settlement orders within five seconds.',
33:'Keep the page to one primary conclusion, three core metrics, one trend chart, and two action modules. Ranking, SKU, or campaign analysis belongs on secondary pages.',
34:'Use bottom sheets for period and channel filters. Trend points reveal daily values on tap. Metric cards are clickable only when a stable detail definition exists.',
37:'Colors: canvas #F4F7FB; card #FFFFFF; outline #CFE5F7; primary #7864EF; positive #27B77A; warning #FF8C52; text #20263B; secondary text #7B849B.',
38:'Layout: 16 px safe margins; 16 px card padding; 12 px section gap; 14 px card radius; 12 px metric radius. Suggested type: numbers 20–24 px / semibold, section titles 17 px / semibold, helper text 12–13 px.',
40:'Input: user-supplied User Details screenshot, used only as a visual-style reference.',
41:'Page scope: sales overview only. Excludes user management, goods management, commission configuration, and development.',
42:'Open decisions: metric definitions, channel list, time zone, currency, refund treatment, and refresh frequency.',
43:'Acceptance samples should cover long values, zero data, negative growth, unavailable values, and error states.',
45:'Note. All sales values shown in this report are interface examples and do not represent actual business performance.'
})
for idx,val in repl.items(): set_para(d.paragraphs[idx],val)

# cover metadata table
t=d.tables[0]
t.cell(0,0).text='Mobile overview · visual and interaction specification\nDesign only; no development'
t.cell(0,2).text='Design report\nJuly 2026'

# findings table
t=d.tables[1]
vals=[
['Theme','Observation','Design implication'],
['Hierarchy','Card groups create a clear scan path','Keep grouped cards; emphasize net received'],
['Color','Purple leads; blue outlines define boundaries','Use purple for charts and selected states'],
['Action','Primary links sit at the card edge','Make order details the sole primary action'],
]
for row,items in zip(t.rows,vals):
    for cell,val in zip(row.cells,items): cell.text=val

# headers
for sec in d.sections:
    for p in sec.header.paragraphs:
        if 'Report title' in p.text: set_para(p,'销售数据页面设计')
        if 'Date' in p.text: set_para(p,'2026.07')

apply_cjk_fonts(d)
d.save(OUT)
replace_cover_image(OUT)
print(OUT)
