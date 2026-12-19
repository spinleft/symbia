import { publishPractice } from './practices.ts'
import type { DB } from '../../packages/database/index.ts'
import { create, offerTask, revise } from '../../packages/domain/index.ts'
import { item } from '../../packages/protocol/index.ts'

const boards = [
  [
    'science',
    '科学',
    'Science',
    '从观察出发，让证据和问题相遇。',
    'Observations, experiments and open questions.',
  ],
  [
    'tech',
    '技术',
    'Technology',
    '讨论软件、硬件与真实的构建经验。',
    'Software, hardware and lessons from building.',
  ],
  [
    'art',
    '艺术与设计',
    'Art & Design',
    '聊聊灵感、创作方法和作品。',
    'Ideas, creative processes and works in progress.',
  ],
  ['nature', '自然', 'Nature', '把目光放到身边的自然世界。', 'Explore the living world around us.'],
  ['life', '生活', 'Life', '把日常经验整理成有用的方法。', 'Everyday ideas, put to the test.'],
  [
    'society',
    '思想与社会',
    'Society',
    '交换观点，也保留分歧。',
    'Thoughts, perspectives and disagreements.',
  ],
  [
    'photo',
    '摄影',
    'Photography',
    '分享光影、取景和摄影实验。',
    'Light, composition and camera experiments.',
  ],
]
export async function seed(db: DB, demo: boolean) {
  await db.tx(async (t) => {
    for (const row of boards)
      await t.rows('INSERT INTO boards VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', row)
    for (const role of ['Curator', 'Connector', 'Moderator', 'Reviewer'])
      await t.rows('INSERT INTO agents(id,name,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [
        role.toLowerCase(),
        role,
        role,
      ])
    await t.rows("INSERT INTO users(id,name) VALUES('symbia','Symbia') ON CONFLICT DO NOTHING")
    if (!demo) {
      if (!(await t.one("SELECT id FROM items WHERE id='welcome'")))
        await create(
          t,
          'symbia',
          item.parse({
            type: 'post',
            title: '欢迎来到共栖 · Welcome to Symbia',
            body: '这是官方使用指南。分享一个亲历的故事，写下条件、观察与待解问题。你可以在设置里选择是否让个人 Agent 自动贡献简化问题。请勿发布私人资料。\n\nShare a first-hand account. Include conditions, observations and open questions. Automatic contributions are opt-in. Please keep private information private.',
            boards: ['society'],
            tags: ['指南', 'Guide'],
          }),
          null,
          false,
          'welcome',
        )
      // Also repair the escaped paragraph break from the initial preview, if unedited.
      await t.rows("UPDATE items SET body=replace(body,$1,$2) WHERE id='welcome' AND version=1", [
        '\\n',
        '\n',
      ])
      await t.rows("UPDATE revisions SET body=replace(body,$1,$2) WHERE item='welcome' AND version=1", [
        '\\n',
        '\n',
      ])
      // A single labelled walkthrough, never seeded as independent user testimony.
      if (!(await t.one("SELECT id FROM items WHERE id='example-night'"))) {
        const common = { boards: ['photo', 'art', 'tech'], tags: ['示范', 'Example', '摄影'] }
        await create(
          t,
          'symbia',
          item.parse({
            ...common,
            type: 'post',
            kind: 'observation',
            title: '示范 · 夜景照片里的横纹是怎么出现的？',
            body: '想象你在同一盏灯下拍了两张夜景照片。缩短曝光时间后，画面出现了横纹。要区分灯光、快门和拍摄模式的影响，下一步会怎么做？\n\n**Example** · A shorter exposure reveals stripes under a street lamp. What would you hold constant in a follow-up test?',
          }),
          null,
          false,
          'example-night',
        )
        await create(
          t,
          'symbia',
          item.parse({
            ...common,
            type: 'question',
            sourceId: 'example-night',
            title: '示范 · 更换光源或快门模式后，横纹是否还在？',
            body: '这是演示问题。可以订阅后续反馈，也可以附上自己的测试条件和结果。\n\n**Example** · Do the bands persist under different lights or shutter modes?',
          }),
          null,
          false,
          'example-question',
        )
        await create(
          t,
          'symbia',
          item.parse({
            ...common,
            type: 'knowledge',
            kind: 'method',
            sourceId: 'example-question',
            title: '示范 · 如何为夜景横纹设计对照拍摄',
            body: '固定机位和光源，一次只改变快门设置。再更换光源，重复这组测试。记录各次的条纹强弱，保留没有观察到条纹的样本。\n\n**Example** · Vary one setting at a time. Repeat under a different light and keep negative observations.',
            conditions: '示范方法，尚未独立验证。Example only, awaiting independent tests.',
          }),
          null,
          false,
          'example-method',
        )
        await offerTask(t, 'example-method', '示范 · 核对拍摄方案是否遗漏变量 / Review the test design')
      }
      return
    }
    if (await t.one("SELECT id FROM items WHERE id='p-night'")) return
    await t.rows(
      "INSERT INTO users(id,name,role) VALUES('alice','林屿','admin'),('bob','阿澈','member'),('carol','闻溪','member') ON CONFLICT DO NOTHING",
    )
    const entries: [string, string, string, string, string[], string[], string?, number?][] = [
      [
        'p-night',
        'alice',
        '夜景摄影里，这些明暗相间的条纹从哪来？',
        '昨晚在街角拍夜景，发现 LED 灯下的照片有一道道横纹。把快门从 1/500 秒调到 1/50 秒，条纹就淡了很多。相同机位换成另一盏灯，结果又不一样。有人做过类似的对照实验吗？',
        ['photo', 'tech', 'art'],
        ['夜景摄影', '光源频闪', '相机'],
        undefined,
        18,
      ],
      [
        'p-moss',
        'bob',
        '一平方米的森林：阳台上的苔藓观察笔记',
        '连续四周，我在同一个时间拍下苔藓的变化。雨后叶片舒展，晴天边缘慢慢卷起。固定角度和一把刻度尺，让这些微小的变化变得可见。',
        ['nature', 'life'],
        ['苔藓', '微景观', '自然观察'],
        undefined,
        61,
      ],
      [
        'p-ink',
        'carol',
        '用几条简单规则，画出有生命感的植物',
        '从一条线开始，每次分叉时稍稍改变方向和长度。保留随机种子，我就能找回某一棵喜欢的树。附上我的生成思路，想听听大家对留白的建议。',
        ['art', 'tech'],
        ['生成艺术', '创意编程', '植物'],
        undefined,
        140,
      ],
      [
        'p-coffee',
        'alice',
        '同一包豆子，为什么冷下来更容易尝出酸味？',
        '把一杯手冲分成三份，隔五分钟再品尝。有哪些条件需要控制，才能更公平地比较风味？',
        ['life', 'science'],
        ['咖啡', '风味'],
        undefined,
        290,
      ],
      [
        'q-night',
        'bob',
        '如何排查夜景拍摄中的异常条纹？',
        '有没有不更换相机也能进行的排查方法？',
        ['tech', 'photo'],
        ['夜景摄影'],
        'p-night',
        23,
      ],
      [
        'q-light',
        'carol',
        '阴天的散射光会如何改变植物的颜色？',
        '想比较不同光线下的色彩表现。',
        ['photo', 'nature', 'art'],
        ['植物', '摄影'],
        undefined,
        92,
      ],
      [
        'q-art',
        'alice',
        '生成艺术中，随机性和作者意图的边界在哪里？',
        '欢迎不同的解读。',
        ['art', 'society'],
        ['生成艺术'],
        'p-ink',
        155,
      ],
      [
        'k-night',
        'alice',
        '夜景横纹的对照拍摄方法',
        '固定机位和光源，分组改变快门速度，再更换光源重复拍摄。记录条纹强弱与拍摄模式，单张照片不足以确定原因。',
        ['photo', 'tech', 'art'],
        ['夜景摄影', '光源频闪'],
        'p-night',
        12,
      ],
      [
        'k-moss',
        'bob',
        '用定点摄影记录苔藓变化',
        '固定相机的位置、拍摄时间和比例尺，记录天气，可以让前后两次观察更容易比较。',
        ['nature', 'photo'],
        ['苔藓'],
        'p-moss',
        42,
      ],
      [
        'k-ink',
        'carol',
        '用随机种子保存生成艺术的构图',
        '保留生成算法版本、参数和随机种子，有助于复现和调整特定的作品。',
        ['tech', 'art'],
        ['生成艺术'],
        'p-ink',
        98,
      ],
    ]
    for (const [id, author, title, body, boards, tags, sourceId, age] of entries) {
      const type = id[0] === 'q' ? 'question' : id[0] === 'k' ? 'knowledge' : 'post'
      await create(
        t,
        author,
        item.parse({
          type,
          title,
          body,
          boards,
          tags,
          invite:
            id === 'p-night' ? '同一盏灯、相同构图，只改变快门速度。记录照片中的条纹有什么变化。' : '',
          sourceId,
          kind: type === 'knowledge' ? 'method' : 'experience',
          conditions: type === 'knowledge' ? '演示案例，仅供讨论。' : '',
        }),
        type === 'knowledge' ? 'curator' : null,
        false,
        id,
      )
      if (type === 'knowledge') {
        await offerTask(t, id)
        if (id !== 'k-night')
          await revise(t, id, 'alice', { status: 'reviewed', reason: '原作者已核对示例' }, false)
      }
      await t.rows(
        "UPDATE items SET created_at=now()-$2 * interval '1 minute',updated_at=now()-$2 * interval '1 minute' WHERE id=$1",
        [id, age],
      )
    }
    await t.rows(
      `INSERT INTO comments(id,author,item,body,board_id) VALUES ('c1','bob','p-night','我在地铁里也遇到过。可以补充一下你当时的快门模式吗？','photo'),('c2','carol','p-night','建议对比同一盏灯在不同亮度下的结果。','tech'),('c3','alice','p-moss','有刻度尺做参考，细节看得更清楚了。','nature')`,
    )
    await t.rows(
      "INSERT INTO marks(owner,kind,target) VALUES ('alice','follow','photo'),('alice','follow','nature'),('bob','like','p-night'),('carol','like','p-night'),('alice','creator','bob'),('bob','bookmark','p-night'),('carol','bookmark','p-night'),('alice','subscribe','q-night')",
    )
    await publishPractice(t, 'alice', {
      confirmed: true,
      boards: ['photo', 'tech'],
      itemIds: ['p-night', 'k-night'],
      entry: {
        title: '夜景横纹与曝光时间',
        summary: '放慢快门后，灯下的横纹变浅，仍有少量残留。',
        conditions: '夜间，固定机位，LED 路灯',
        outcome: 'partial',
        details: {
          problem: '照片里有横纹',
          steps: [{ action: '快门从 1/500 秒调至 1/50 秒', observation: '横纹变浅' }],
          hypotheses: [{ text: '光源频闪可能影响条纹', origin: 'human' }],
          limitations: ['只测了一处光源，未排除相机模式的影响。'],
        },
      },
    })
    await publishPractice(t, 'bob', {
      confirmed: true,
      boards: ['photo'],
      itemIds: ['p-night'],
      entry: {
        title: '地铁灯下的对照',
        summary: '改慢快门后仍有明显条纹。',
        conditions: '车厢内，手机自动模式',
        outcome: 'failure',
      },
    })
  })
}
