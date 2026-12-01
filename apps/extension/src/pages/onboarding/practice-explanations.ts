// Follow the main app’s STAGED_EXPLANATION_PROMPT: give the contextual meaning
// and usage, then the same meaning in easier English. The localized deep notes
// can include a short, independent English usage example.
const ENGLISH = {
  curiosity: [
    "**Curiosity** is the desire to find out more. On this walk, it’s what makes the narrator leave the main road.",
    "The walker wants to see what is off the main road. That is why they leave it.",
    "Out of curiosity, I opened the old box."
  ],
  detour: [
    "A **detour** takes you away from the usual or direct route. Here, it takes the group past the old station.",
    "They take a different way instead of their usual road. They go past the old station.",
    "We took a detour to avoid roadwork."
  ],
  "change of plans": [
    "A **change of plans** means deciding to do something different from what you intended. Here, it leaves the group time to walk by the river.",
    "They decide to do something different. Now they have time to walk by the river."
  ],
  improvise: [
    "To **improvise** is to come up with a solution without having one planned. When the bridge closes, the group has to think of another way on the spot.",
    "The bridge is closed. They do not have another plan, so they have to think of what to do now.",
    "We didn’t have a map, so we had to improvise."
  ],
  resilient: [
    "**Resilient** describes something that can recover after a setback. It fits the garden because the plants keep growing after the storm.",
    "The storm was hard on the garden, but it did not stop the plants from growing.",
    "These plants are resilient. They grow back after a frost."
  ],
  "little garden": [
    "A **little garden** is a small area where plants grow. Here, it’s the one beside the path that survives the storm.",
    "There is a small place with plants by the path. The plants keep growing after the storm."
  ],
  stay: [
    "In ‘stay curious,’ **stay** means to continue being a certain way. It goes with an adjective here and doesn’t mean remaining in one place.",
    "Keep wanting to learn. Here, stay is about how you feel, not where you are.",
    "Stay calm and take a deep breath."
  ],
  "stay curious": [
    "**Stay curious** is advice to keep wanting to find out more. The next caption suggests looking out the window as one way to do that.",
    "Keep wanting to learn. Look out the window and notice what you see."
  ],
  "look out the window": [
    "**Look out the window** means to look through the window at what’s outside. It’s an invitation to see the scenery, not a warning.",
    "Look through the window. See what is outside."
  ],
  "winds through": [
    "**Winds through** describes a route that bends as it passes through a place. Here, the river curves across the valley.",
    "The river goes through the land between the hills. It turns as it goes.",
    "The path winds through the trees."
  ],
  "at dusk": [
    "**At dusk** means when daylight is fading in the evening. It tells you when everything in the scene slows down.",
    "It is almost dark in the evening. That is when things slow down."
  ],
  curious: [
    "**Curious** means interested in finding out more. ‘Stay curious’ encourages the listener to keep noticing and exploring what’s outside.",
    "Keep wanting to know more. Look outside and see what is there."
  ],
  valley: [
    "A **valley** is an area of low land between hills or mountains. In the caption, it’s the land the river winds through.",
    "The river goes through low land. There are hills on both sides."
  ],
  dusk: [
    "**Dusk** is the time in the evening when daylight fades but it isn’t quite dark. Here it sets the time when things start to slow down.",
    "It is evening. It is getting dark, and things slow down."
  ],
  unavailable: [
    "The quote shows the original wording. The guide has no prepared explanation for this selection.",
    "Read the words in the quote. There’s no extra practice note for this selection."
  ]
} as const;

type ExplanationKey = keyof typeof ENGLISH;

const DETAILED = {
  "en-US": {
    curiosity: "In ‘curiosity led me away,’ the noun ‘curiosity’ is the subject of ‘led.’ No one is guiding the narrator; they turn off the main road because they want to see what’s there. ‘Out of curiosity’ is another way to give this reason for an action.",
    detour: "The group goes past the old station because they take a different route. The usual phrase is ‘take a detour’: the detour is the route you take, not the place you’re going.",
    "change of plans": "The group decides to do something different from what they originally intended. In this story, that change leaves them time for a walk beside the river.",
    improvise: "The closed bridge makes the original route impossible. The group has to decide what to do right then, without an alternative already planned.",
    resilient: "The little garden survives the storm and continues to grow. Resilient emphasizes recovering after a setback, not avoiding trouble altogether.",
    "little garden": "The phrase refers to the small patch of plants beside the path. Little describes its size; resilient describes how it recovered after the storm.",
    stay: "In ‘stay curious,’ stay is followed by an adjective. It means to continue being curious, not to stay in one place.",
    "stay curious": "This is a gentle instruction to keep wanting to learn. The next line invites the listener to look out the window and notice what they see.",
    "look out the window": "The speaker wants the listener to look through the window at the scenery outside. Here, ‘look out’ is not a warning to watch for danger.",
    "winds through": "The river doesn’t follow a straight line. ‘Winds through’ describes how its course bends as it crosses the valley.",
    "at dusk": "This phrase places the scene in the evening transition between daylight and darkness. At tells us when everything starts to slow down.",
    curious: "Here curious means interested in finding out more about the world outside the train. It doesn’t mean strange or unusual in this line.",
    valley: "The valley is the low area between the hills that the river passes through. The word names the surrounding land, not the river itself.",
    dusk: "Dusk is when daylight fades in the evening, before it becomes fully dark. The caption uses that time of day to set a quiet mood.",
    unavailable: "The guide can show the original sentence or caption for this selection, but it doesn’t have a prepared detailed explanation for these words."
  },
  "zh-CN": {
    curiosity: "在 “curiosity led me away” 里，curiosity（好奇心）是 led 的主语。不是有人带路，而是叙述者想看看大路以外有什么，所以离开了大路。Out of curiosity 也常用来表示“出于好奇”。",
    detour: "一行人没有走平常的路线，而是绕经旧车站。常用搭配是 take a detour（绕道）。Detour 指改走的路线，不是目的地。",
    "change of plans": "一行人做了与原先打算不同的安排。在故事里，这一改变让他们有时间到河边散步。",
    improvise: "桥关闭后，原来的路线走不通了。大家没有事先准备备用方案，只能当场想办法。",
    resilient: "小花园挺过了暴风雨，之后继续生长。Resilient 强调遇到挫折后能够恢复，而不是从未受到影响。",
    "little garden": "这个短语指小路旁那一小片种着植物的地方。Little 说明花园不大，resilient 则说明它经受住了暴风雨并恢复了生长。",
    stay: "在 “stay curious” 中，stay 后面接形容词，表示继续保持好奇，而不是待在某个地方。",
    "stay curious": "这句话是在鼓励对方保持求知欲。下一句请对方看看窗外，留心眼前的景色。",
    "look out the window": "说话者请对方透过车窗看外面的景色。这里的 “look out” 并不是在提醒对方有危险。",
    "winds through": "河流并不是笔直地穿过山谷，而是弯弯曲曲地流过。Winds through 描写的就是这样一条蜿蜒的路线。",
    "at dusk": "这个短语将场景设在黄昏，也就是天色由明转暗的时候。At 表明万物是什么时候慢下来的。",
    curious: "这里的 curious 表示对火车窗外的世界感兴趣，想多了解一些，并不是说它奇怪。",
    valley: "Valley 是山丘之间地势较低的地方，河流从那里流过。这个词指周围的地形，而不是河流本身。",
    dusk: "Dusk 指傍晚日光逐渐消退、天还没有完全黑下来的时候。字幕借这个时段营造出宁静的气氛。",
    unavailable: "练习可以显示所选文字所在的原句或字幕，但没有为这段文字准备详细讲解。"
  },
  "zh-TW": {
    curiosity: "在 “curiosity led me away” 裡，curiosity（好奇心）是 led 的主詞。不是有人帶路，而是敘事者想看看大路以外有什麼，所以離開了大路。Out of curiosity 也常用來表示「出於好奇」。",
    detour: "一行人沒走平常的路線，而是繞經舊車站。常見搭配是 take a detour（繞道）。Detour 指改走的路線，不是目的地。",
    "change of plans": "一行人改了原本的安排。在故事裡，這個變動讓他們有時間到河邊散步。",
    improvise: "橋封閉後，原本的路線走不通了。大家沒有事先準備替代方案，只能當場想辦法。",
    resilient: "小花園挺過了暴風雨，之後繼續生長。Resilient 強調遇到挫折後能夠恢復，而不是從未受到影響。",
    "little garden": "這個片語指小路旁那一小塊種著植物的地方。Little 是在說花園不大，resilient 則是在說它如何從暴風雨中恢復。",
    stay: "在 “stay curious” 裡，stay 後面接形容詞，意思是繼續保持好奇，而不是待在某個地方。",
    "stay curious": "這句話是鼓勵對方保持求知慾。下一句請對方看看窗外，留意眼前的景色。",
    "look out the window": "說話者請對方透過車窗看外面的風景。這裡的 “look out” 不是在提醒對方有危險。",
    "winds through": "河流不是筆直地穿過山谷，而是蜿蜒流過。Winds through 描寫的是河道彎曲的樣子。",
    "at dusk": "這個片語將場景設在黃昏，也就是天空由亮轉暗的時刻。At 表示一切是在什麼時候慢下來的。",
    curious: "這裡的 curious 表示對火車窗外的世界感到好奇、想多了解一些，並不是說它很奇怪。",
    valley: "Valley 是山丘之間地勢較低的地方，河流從那裡流過。這個詞指的是地形，不是河流本身。",
    dusk: "Dusk 指傍晚日光逐漸消退、天還沒有完全黑下來的時候。字幕用這個時段營造寧靜的氣氛。",
    unavailable: "練習可以顯示所選文字所在的原句或字幕，但沒有為這段文字準備詳細解說。"
  },
  "ja-JP": {
    curiosity: "語り手は、いつもの道の先に何があるか知りたくて、大通りを外れます。ここでの「curiosity led me」は、その好奇心が行動のきっかけになったことを表します。",
    detour: "一行はいつもの道を外れ、古い駅の前を通ります。Detour は目的地ではなく、いつもとは違う道を通ることを指します。",
    "change of plans": "一行は当初の予定を変更しました。この話では、そのおかげで川沿いを散歩する時間ができました。",
    improvise: "橋が閉鎖され、予定していた道を通れなくなりました。別の案を用意していなかった一行は、その場でどうするかを考えます。",
    resilient: "小さな庭は嵐を乗り越え、その後も育ち続けました。Resilient が強調するのは、被害を受けないことではなく、困難のあとに回復できることです。",
    "little garden": "小道のそばで植物が育つ小さな庭を指します。Little は庭の大きさを、resilient は嵐から立ち直ったことを表しています。",
    stay: "「Stay curious」では、stay のあとに形容詞が続きます。ここでは、同じ場所にとどまることではなく、好奇心を持ち続けることを意味します。",
    "stay curious": "好奇心を持ち続けようと、やさしく促しています。次のせりふでは、窓の外を眺めて、見えるものに目を向けるよう勧めています。",
    "look out the window": "話し手は、窓越しに外の景色を見るよう促しています。ここでの「look out」は、危険に注意するよう警告する言い方ではありません。",
    "winds through": "川は谷をまっすぐ流れるのではなく、曲がりながら流れていきます。「Winds through」は、その曲がりくねった流れ方を表しています。",
    "at dusk": "場面が、日が暮れてあたりが暗くなり始めるころであることを示します。At は、いつ物事の動きがゆるやかになるかを伝えています。",
    curious: "ここでの curious は、列車の外に広がる世界に興味があり、もっと知りたい気持ちを表します。「奇妙な」という意味ではありません。",
    valley: "Valley は、川が流れる丘と丘の間の低地です。この単語が指すのは、川そのものではなく、その周りの地形です。",
    dusk: "Dusk は、夕方になって日が暮れ始め、まだ真っ暗ではない時間帯です。字幕では、この時間帯によって静かな雰囲気を出しています。",
    unavailable: "選んだ語句が出てくる原文や字幕は確認できますが、この練習には、その語句についての詳しい解説は用意されていません。"
  },
  "ko-KR": {
    curiosity: "화자는 익숙한 길 밖에 무엇이 있는지 알고 싶어서 큰길을 벗어납니다. ‘Curiosity led me’는 그런 호기심이 선택의 이유였다는 뜻입니다.",
    detour: "일행은 평소 가던 길 대신 오래된 역을 지나는 길을 택합니다. Detour는 목적지가 아니라 평소와 다른 길로 돌아가는 것을 말합니다.",
    "change of plans": "일행은 원래 하려던 일을 바꾸기로 합니다. 이 이야기에서는 계획을 바꾼 덕분에 강가를 걸을 시간이 생겼습니다.",
    improvise: "다리가 막혀 원래 길로 갈 수 없게 됩니다. 다른 길을 미리 정해 두지 않았기 때문에 일행은 그 자리에서 방법을 찾아야 합니다.",
    resilient: "작은 정원은 폭풍을 견뎌 내고 계속 자랐습니다. Resilient는 어려움을 피한다는 뜻이 아니라, 어려움을 겪은 뒤에도 회복할 수 있다는 뜻입니다.",
    "little garden": "오솔길 옆에 식물이 자라는 작은 정원을 가리킵니다. Little은 정원의 크기를, resilient는 폭풍 이후 회복한 모습을 나타냅니다.",
    stay: "‘Stay curious’에서 stay 뒤에는 형용사가 옵니다. 여기서는 한곳에 머무는 것이 아니라 호기심을 계속 가지라는 뜻입니다.",
    "stay curious": "계속 배우고 싶어 하는 마음을 가지라는 부드러운 권유입니다. 다음 자막에서는 창밖을 보고 눈앞의 풍경에 주의를 기울이라고 합니다.",
    "look out the window": "화자는 창문 너머로 바깥 풍경을 보라고 합니다. 여기서 ‘look out’은 위험하니 조심하라는 경고가 아닙니다.",
    "winds through": "강은 곧게 흐르지 않고 굽이굽이 골짜기를 지나갑니다. ‘Winds through’는 이렇게 굽은 길을 따라 흐르는 모습을 나타냅니다.",
    "at dusk": "해가 지고 어두워지기 시작하는 때를 나타내는 표현입니다. At은 모든 것이 언제 느려지기 시작하는지를 알려 줍니다.",
    curious: "여기서 curious는 기차 밖 세상에 관심이 생겨 더 알고 싶다는 뜻입니다. ‘이상하다’는 뜻으로 쓰인 것이 아닙니다.",
    valley: "Valley는 강이 지나가는 언덕 사이의 낮은 땅인 골짜기입니다. 강 자체가 아니라 그 주변의 지형을 가리킵니다.",
    dusk: "Dusk는 저녁 햇빛이 사라져 가지만 아직 완전히 어둡지 않은 때입니다. 자막에서는 이 시간대를 통해 조용한 분위기를 전합니다.",
    unavailable: "선택한 부분이 들어 있는 원래 문장이나 자막은 볼 수 있지만, 이 표현에 대해 준비된 자세한 설명은 없습니다."
  },
  "es-419": {
    curiosity: "La persona que cuenta la historia sale del camino principal porque quiere descubrir qué hay más allá de la ruta conocida. En «curiosity led me», la curiosidad es lo que motiva esa decisión.",
    detour: "El grupo deja su ruta habitual y pasa por la antigua estación. Detour se refiere al desvío que toma, no a su destino.",
    "change of plans": "El grupo decide hacer algo distinto de lo previsto. En esta historia, el cambio les deja tiempo para dar un paseo junto al río.",
    improvise: "Con el puente cerrado, ya no se puede seguir la ruta prevista. Como no tienen una alternativa preparada, deben decidir qué hacer en ese mismo momento.",
    resilient: "El pequeño jardín resiste la tormenta y sigue creciendo. Resilient destaca la capacidad de recuperarse después de una dificultad, no la de evitarla por completo.",
    "little garden": "La frase se refiere al pequeño espacio con plantas junto al sendero. Little indica el tamaño del jardín; resilient describe cómo se recuperó tras la tormenta.",
    stay: "En «stay curious», después de stay viene un adjetivo. Significa seguir sintiendo curiosidad, no quedarse en un lugar.",
    "stay curious": "Es una invitación amable a conservar las ganas de aprender. En la línea siguiente, se invita a mirar por la ventana y prestar atención a lo que se ve.",
    "look out the window": "Se le pide a la otra persona que mire el paisaje por la ventana. Aquí «look out» no es una advertencia de peligro.",
    "winds through": "El río no sigue una línea recta. «Winds through» describe las curvas que hace al atravesar el valle.",
    "at dusk": "La expresión sitúa la escena al anochecer, cuando la luz del día va desapareciendo. At indica cuándo empieza a hacerse más lento todo.",
    curious: "Aquí curious significa que a la persona le interesa descubrir más sobre el mundo que ve desde el tren. No significa raro ni extraño en esta frase.",
    valley: "El valle es el terreno bajo entre las colinas por donde pasa el río. La palabra nombra el terreno que lo rodea, no el río en sí.",
    dusk: "Dusk es el momento de la tarde en que la luz va desapareciendo sin que todavía esté oscuro del todo. El subtítulo usa ese momento para crear un ambiente tranquilo.",
    unavailable: "Puedes ver la oración o el subtítulo original de la selección, pero la guía no tiene una explicación detallada preparada para esas palabras."
  },
  "pt-BR": {
    curiosity: "Quem narra a história sai da estrada principal porque quer descobrir o que há além do caminho conhecido. Em ‘curiosity led me’, é a curiosidade que motiva essa escolha.",
    detour: "O grupo sai do trajeto habitual e passa pela estação antiga. Detour se refere ao desvio no percurso, não ao destino.",
    "change of plans": "O grupo decide fazer algo diferente do que havia planejado. Na história, essa mudança deixa tempo para uma caminhada à beira do rio.",
    improvise: "Com a ponte fechada, já não é possível seguir pelo caminho planejado. Sem uma alternativa pronta, o grupo precisa decidir na hora o que fazer.",
    resilient: "O jardim sobrevive à tempestade e continua crescendo. Resilient destaca a capacidade de se recuperar de uma dificuldade, não de passar por ela sem sofrer nenhum efeito.",
    "little garden": "A expressão se refere ao pequeno espaço com plantas ao lado do caminho. Little descreve o tamanho do jardim; resilient diz que ele conseguiu se recuperar depois da tempestade.",
    stay: "Em ‘stay curious’, stay vem seguido de um adjetivo. Significa continuar com curiosidade, e não ficar no mesmo lugar.",
    "stay curious": "É um convite gentil a manter a vontade de aprender. Na fala seguinte, a pessoa é convidada a olhar pela janela e reparar no que vê.",
    "look out the window": "O pedido é para olhar a paisagem do lado de fora pela janela do trem. Aqui, ‘look out’ não é um aviso de perigo.",
    "winds through": "O rio não segue em linha reta. ‘Winds through’ descreve seu curso sinuoso enquanto ele atravessa o vale.",
    "at dusk": "A expressão situa a cena ao entardecer, quando a luz do dia começa a desaparecer. At indica quando tudo vai ficando mais lento.",
    curious: "Aqui, curious significa ter interesse em descobrir mais sobre o mundo do lado de fora do trem. Não quer dizer estranho ou incomum nessa fala.",
    valley: "O vale é a área baixa entre as colinas por onde passa o rio. A palavra dá nome ao terreno ao redor, não ao rio em si.",
    dusk: "Dusk é o período em que a luz do dia diminui no fim da tarde, antes de escurecer por completo. A legenda usa esse momento para criar um clima tranquilo.",
    unavailable: "O guia mostra a frase ou a legenda original da seleção, mas não tem uma explicação detalhada preparada para essas palavras."
  },
  "fr-FR": {
    curiosity: "La personne qui raconte l’histoire quitte la route principale pour découvrir ce qui se trouve au-delà du trajet habituel. Dans « curiosity led me », la curiosité est ce qui motive ce choix.",
    detour: "Le groupe quitte son trajet habituel et passe devant l’ancienne gare. Detour désigne le changement d’itinéraire, pas la destination.",
    "change of plans": "Le groupe décide de faire autre chose que ce qui était prévu. Dans cette histoire, ce changement lui laisse le temps de se promener au bord de la rivière.",
    improvise: "Le pont est fermé, donc l’itinéraire prévu n’est plus possible. Faute de solution de rechange, le groupe doit décider sur le moment de ce qu’il va faire.",
    resilient: "Le petit jardin survit à la tempête et continue de pousser. Resilient souligne la capacité à se remettre d’une épreuve, pas le fait d’y échapper.",
    "little garden": "L’expression désigne le petit coin de verdure au bord du sentier. Little décrit sa taille, tandis que resilient indique qu’il a pu se remettre de la tempête.",
    stay: "Dans « stay curious », stay est suivi d’un adjectif. Il signifie rester curieux, et non rester au même endroit.",
    "stay curious": "C’est une invitation à garder l’envie d’apprendre. La réplique suivante invite à regarder par la fenêtre et à prêter attention à ce qu’on voit.",
    "look out the window": "La personne demande de regarder le paysage à travers la fenêtre du train. Ici, « look out » n’est pas un avertissement face à un danger.",
    "winds through": "La rivière ne suit pas un cours rectiligne. « Winds through » décrit les méandres qu’elle forme en traversant la vallée.",
    "at dusk": "L’expression situe la scène au crépuscule, quand la lumière du jour baisse. At indique à quel moment tout commence à ralentir.",
    curious: "Ici, curious exprime l’envie d’en savoir plus sur le monde qu’on aperçoit depuis le train. Le mot ne veut pas dire « étrange » dans cette réplique.",
    valley: "La vallée est le terrain bas entre les collines où coule la rivière. Le mot désigne le relief environnant, et non la rivière elle-même.",
    dusk: "Dusk désigne le crépuscule, quand la lumière baisse le soir sans qu’il fasse encore complètement nuit. Le sous-titre choisit ce moment pour créer une ambiance paisible.",
    unavailable: "Le guide peut afficher la phrase ou le sous-titre d’origine, mais il ne contient pas d’explication détaillée préparée pour les mots sélectionnés."
  },
  "de-DE": {
    curiosity: "Die erzählende Person verlässt die Hauptstraße, weil sie herausfinden möchte, was abseits des vertrauten Wegs liegt. In „curiosity led me“ ist die Neugier der Grund für diese Entscheidung.",
    detour: "Die Gruppe verlässt ihre übliche Strecke und kommt am alten Bahnhof vorbei. Detour bezeichnet den Umweg, nicht das Ziel.",
    "change of plans": "Die Gruppe entscheidet sich, etwas anderes zu tun als ursprünglich geplant. Dadurch bleibt ihr in der Geschichte Zeit für einen Spaziergang am Fluss.",
    improvise: "Die Brücke ist gesperrt, also kann die Gruppe nicht wie geplant weitergehen. Ohne vorbereitete Alternative muss sie an Ort und Stelle entscheiden, was sie tut.",
    resilient: "Der kleine Garten übersteht den Sturm und wächst weiter. Resilient betont, dass er sich nach einem Rückschlag erholt, nicht dass der Sturm ihm gar nichts anhaben konnte.",
    "little garden": "Der Ausdruck meint das kleine Stück bepflanzter Erde am Weg. Little beschreibt die Größe; resilient beschreibt, wie sich der Garten nach dem Sturm erholt hat.",
    stay: "In „stay curious“ folgt auf stay ein Adjektiv. Man soll neugierig bleiben und nicht etwa am selben Ort bleiben.",
    "stay curious": "Das ist eine freundliche Aufforderung, sich die Lust aufs Lernen zu bewahren. Die nächste Zeile lädt dazu ein, aus dem Fenster zu schauen und aufmerksam zu beobachten.",
    "look out the window": "Die angesprochene Person soll durch das Zugfenster auf die Landschaft draußen schauen. „Look out“ ist hier keine Warnung vor einer Gefahr.",
    "winds through": "Der Fluss verläuft nicht geradeaus. „Winds through“ beschreibt, wie er sich in vielen Kurven durch das Tal schlängelt.",
    "at dusk": "Der Ausdruck verortet die Szene in der Abenddämmerung, wenn das Tageslicht nachlässt. At gibt an, wann alles langsamer wird.",
    curious: "Curious bedeutet hier, dass man mehr über die Welt draußen erfahren möchte, die man vom Zug aus sieht. In dieser Zeile bedeutet es nicht „seltsam“.",
    valley: "Das Tal ist das tiefer gelegene Gebiet zwischen den Hügeln, durch das der Fluss fließt. Das Wort bezeichnet das Gelände, nicht den Fluss selbst.",
    dusk: "Dusk ist die Abenddämmerung, in der das Tageslicht schwindet, es aber noch nicht ganz dunkel ist. Der Untertitel nutzt diese Tageszeit, um eine ruhige Stimmung zu vermitteln.",
    unavailable: "Der Leitfaden zeigt den ursprünglichen Satz oder Untertitel, enthält aber keine vorbereitete ausführliche Erklärung für die ausgewählten Wörter."
  },
  "ru-RU": {
    curiosity: "Рассказчику хочется узнать, что находится за пределами привычного маршрута, поэтому он сворачивает с главной дороги. В выражении «curiosity led me» именно любопытство объясняет этот выбор.",
    detour: "Группа отклоняется от обычного маршрута и проходит мимо старой станции. Detour обозначает обходной путь, а не пункт назначения.",
    "change of plans": "Группа решает поступить не так, как собиралась изначально. В этой истории благодаря перемене у них остаётся время прогуляться вдоль реки.",
    improvise: "Мост закрыт, и пройти запланированным путём не получается. Запасного плана нет, поэтому решение приходится принимать на месте.",
    resilient: "Маленький сад пережил бурю и продолжил расти. Слово resilient подчёркивает способность восстановиться после трудностей, а не избежать их.",
    "little garden": "Так называют небольшой участок с растениями рядом с тропинкой. Little описывает его размер, а resilient — способность сада восстановиться после бури.",
    stay: "В выражении «stay curious» после stay стоит прилагательное. Здесь нужно сохранять любопытство, а не оставаться на одном месте.",
    "stay curious": "Это мягкий призыв сохранять желание узнавать новое. Следующая реплика предлагает выглянуть в окно и внимательно посмотреть на то, что видно снаружи.",
    "look out the window": "Говорящий предлагает посмотреть на пейзаж через окно поезда. Здесь «look out» не предупреждает об опасности.",
    "winds through": "Река течёт не по прямой. «Winds through» описывает, как её русло извивается, проходя через долину.",
    "at dusk": "Выражение относит происходящее к сумеркам, когда дневной свет угасает. At указывает, когда всё начинает замедляться.",
    curious: "Здесь curious означает желание узнать больше о мире за окном поезда. В этой реплике слово не значит «странный» или «необычный».",
    valley: "Долина — низкая местность между холмами, по которой течёт река. Это слово называет окружающую местность, а не саму реку.",
    dusk: "Dusk означает вечерние сумерки: дневной свет уже угасает, но полная темнота ещё не наступила. Это время суток помогает передать спокойное настроение.",
    unavailable: "В руководстве видны исходное предложение или субтитры, но для выделенных слов не подготовлено подробное объяснение."
  },
  "ar-SA": {
    curiosity: "يريد الراوي اكتشاف ما يوجد خارج الطريق المألوف، فيغادر الطريق الرئيسي. وفي عبارة «curiosity led me» يكون الفضول هو الدافع وراء هذا القرار.",
    detour: "تترك المجموعة مسارها المعتاد وتمرّ بمحاذاة المحطة القديمة. تشير كلمة detour إلى الطريق البديل، لا إلى الوجهة.",
    "change of plans": "تقرر المجموعة أن تفعل شيئًا مختلفًا عما كانت تنوي فعله. وفي القصة يتيح لها هذا التغيير وقتًا للمشي بجانب النهر.",
    improvise: "أصبح المسار الأصلي غير ممكن بعد إغلاق الجسر. ولأن المجموعة لم تُعِدّ خطة بديلة، كان عليها أن تقرر ما ستفعله في الحال.",
    resilient: "صمدت الحديقة الصغيرة أمام العاصفة وواصلت النمو. تؤكد كلمة resilient القدرة على التعافي بعد الشدة، لا تجنّبها تمامًا.",
    "little garden": "تشير العبارة إلى المساحة الصغيرة المزروعة بجانب الممر. تصف little حجم الحديقة، بينما تصف resilient قدرتها على التعافي بعد العاصفة.",
    stay: "تأتي صفة بعد stay في عبارة «stay curious». ومعناها هنا أن تظل محبًا للاستكشاف، لا أن تبقى في مكان واحد.",
    "stay curious": "هذه دعوة لطيفة إلى الاحتفاظ بالرغبة في التعلّم. وفي السطر التالي يدعو المتحدث المستمع إلى النظر من النافذة والانتباه لما يراه.",
    "look out the window": "يطلب المتحدث من المستمع أن ينظر عبر نافذة القطار إلى المشهد في الخارج. ولا تحمل عبارة «look out» هنا معنى التحذير من خطر.",
    "winds through": "لا يجري النهر في خط مستقيم. تصف عبارة «winds through» كيف يتعرّج مجراه أثناء عبوره الوادي.",
    "at dusk": "تضع هذه العبارة المشهد في وقت الغسق، حين يبدأ ضوء النهار بالتلاشي. وتحدد at متى يبدأ كل شيء بالتباطؤ.",
    curious: "تعني curious هنا الرغبة في معرفة المزيد عن العالم خارج القطار. ولا تعني أن شيئًا ما غريب أو غير مألوف في هذا السطر.",
    valley: "الوادي هو الأرض المنخفضة بين التلال التي يجري فيها النهر. وتدل الكلمة على التضاريس المحيطة، لا على النهر نفسه.",
    dusk: "كلمة dusk تعني الغسق، حين يتلاشى ضوء النهار مساءً قبل أن يحلّ الظلام التام. ويُستخدم هذا الوقت في الترجمة المصاحبة لنقل إحساس بالهدوء.",
    unavailable: "يعرض الدليل الجملة الأصلية أو نصّ الترجمة المصاحبة، لكنه لا يحتوي على شرح مفصل مُعدّ لهذه الكلمات المحددة."
  },
  "hi-IN": {
    curiosity: "कहानी सुनाने वाला मुख्य रास्ते से हटता है, क्योंकि वह जानना चाहता है कि जाने-पहचाने रास्ते से आगे क्या है। ‘Curiosity led me’ में उसकी जिज्ञासा ही इस फ़ैसले की वजह है।",
    detour: "समूह अपने सामान्य रास्ते के बजाय पुराने स्टेशन के पास से होकर जाता है। Detour का मतलब बदला हुआ रास्ता है, मंज़िल नहीं।",
    "change of plans": "समूह पहले से तय काम की जगह कुछ और करने का फ़ैसला करता है। कहानी में इस बदलाव से उन्हें नदी के किनारे टहलने का समय मिल जाता है।",
    improvise: "पुल बंद होने से तय रास्ते पर आगे जाना मुमकिन नहीं है। कोई दूसरा रास्ता पहले से तय नहीं था, इसलिए समूह को उसी समय उपाय सोचना पड़ता है।",
    resilient: "छोटा बगीचा तूफ़ान के बाद भी फिर से बढ़ता है। Resilient का ज़ोर मुश्किल के बाद सँभलने पर है, न कि मुश्किल से पूरी तरह बच जाने पर।",
    "little garden": "यह रास्ते के पास पौधों वाली छोटी-सी जगह है। Little बगीचे के आकार को बताता है, जबकि resilient बताता है कि वह तूफ़ान के बाद फिर सँभल गया।",
    stay: "‘Stay curious’ में stay के बाद एक विशेषण है। यहाँ इसका मतलब जिज्ञासु बने रहना है, किसी जगह पर रुके रहना नहीं।",
    "stay curious": "यह नई बातें सीखने की चाह बनाए रखने का एक दोस्ताना सुझाव है। अगली पंक्ति में खिड़की के बाहर देखकर वहाँ की चीज़ों पर ध्यान देने को कहा गया है।",
    "look out the window": "बोलने वाला रेल की खिड़की से बाहर का नज़ारा देखने को कह रहा है। यहाँ ‘look out’ किसी ख़तरे से सावधान रहने की चेतावनी नहीं है।",
    "winds through": "नदी सीधी नहीं बहती। ‘Winds through’ बताता है कि घाटी को पार करते हुए नदी का रास्ता कैसे बल खाता है।",
    "at dusk": "यह वाक्यांश बताता है कि दृश्य गोधूलि के समय का है, जब दिन की रोशनी कम होने लगती है। At बताता है कि सब कुछ कब धीमा पड़ने लगता है।",
    curious: "यहाँ curious का मतलब रेल के बाहर की दुनिया के बारे में और जानने की इच्छा है। इस पंक्ति में इसका मतलब ‘अजीब’ नहीं है।",
    valley: "Valley यानी पहाड़ियों के बीच की नीची ज़मीन, जहाँ से नदी बहती है। यह शब्द उस इलाके को बताता है, नदी को नहीं।",
    dusk: "Dusk शाम का वह समय है जब दिन की रोशनी कम हो रही होती है, लेकिन पूरा अँधेरा अभी नहीं हुआ होता। सबटाइटल इस समय से शांत माहौल बनाता है।",
    unavailable: "गाइड में चुने गए शब्दों का मूल वाक्य या सबटाइटल दिखता है, लेकिन इनके लिए पहले से तैयार विस्तृत व्याख्या नहीं है।"
  },
  "id-ID": {
    curiosity: "Pencerita meninggalkan jalan utama karena ingin tahu apa yang ada di luar rute yang biasa dilaluinya. Dalam ‘curiosity led me’, rasa ingin tahu itulah yang mendorong pilihannya.",
    detour: "Rombongan keluar dari rute biasanya dan melewati stasiun lama. Detour menunjuk pada jalan memutar yang diambil, bukan tujuannya.",
    "change of plans": "Rombongan memutuskan untuk melakukan sesuatu yang berbeda dari rencana awal. Dalam cerita ini, mereka jadi punya waktu untuk berjalan di tepi sungai.",
    improvise: "Jembatan ditutup sehingga rute semula tidak bisa dilalui. Karena belum punya rencana cadangan, rombongan harus memutuskan saat itu juga apa yang akan dilakukan.",
    resilient: "Kebun kecil itu bertahan dari badai dan terus tumbuh. Resilient menekankan kemampuan untuk pulih setelah mengalami kesulitan, bukan untuk sepenuhnya menghindarinya.",
    "little garden": "Frasa ini menunjuk pada petak kecil berisi tanaman di tepi jalan setapak. Little menerangkan ukurannya, sedangkan resilient menunjukkan bahwa kebun itu bisa pulih setelah badai.",
    stay: "Dalam ‘stay curious’, stay diikuti kata sifat. Artinya tetap ingin tahu, bukan menetap di satu tempat.",
    "stay curious": "Ini ajakan untuk terus ingin belajar. Pada baris berikutnya, pendengar diajak melihat ke luar jendela dan memperhatikan apa yang terlihat.",
    "look out the window": "Pembicara meminta pendengar melihat pemandangan di luar lewat jendela kereta. Di sini, ‘look out’ bukan peringatan akan bahaya.",
    "winds through": "Aliran sungainya tidak lurus. ‘Winds through’ menggambarkan bagaimana sungai itu berkelok-kelok saat melintasi lembah.",
    "at dusk": "Frasa ini menempatkan adegan pada waktu senja, ketika cahaya siang mulai meredup. At menunjukkan kapan semuanya mulai melambat.",
    curious: "Di sini, curious berarti tertarik untuk tahu lebih banyak tentang dunia di luar kereta. Kata ini bukan berarti aneh dalam kalimat tersebut.",
    valley: "Lembah adalah daerah rendah di antara bukit-bukit yang dilalui sungai. Kata ini merujuk pada daerah di sekitarnya, bukan pada sungainya.",
    dusk: "Dusk berarti senja, saat cahaya siang memudar tetapi belum gelap sepenuhnya. Teks takarir menggunakan waktu ini untuk membangun suasana yang tenang.",
    unavailable: "Panduan dapat menampilkan kalimat atau takarir asli untuk pilihan ini, tetapi belum menyediakan penjelasan terperinci untuk kata-kata tersebut."
  },
  "vi-VN": {
    curiosity: "Người kể chuyện rời đường chính vì muốn biết có gì bên ngoài lối đi quen thuộc. Trong ‘curiosity led me’, sự tò mò là lý do khiến họ lựa chọn như vậy.",
    detour: "Cả nhóm rời lộ trình thường đi và vòng qua nhà ga cũ. Detour chỉ đường vòng mà họ đi, không phải nơi họ muốn đến.",
    "change of plans": "Cả nhóm quyết định làm khác với dự định ban đầu. Trong câu chuyện, nhờ thay đổi đó mà họ có thời gian dạo bên bờ sông.",
    improvise: "Cầu đóng nên cả nhóm không thể đi theo đường đã định. Vì không có phương án dự phòng, họ phải nghĩ cách ngay tại chỗ.",
    resilient: "Khu vườn nhỏ vượt qua cơn bão và tiếp tục phát triển. Resilient nhấn mạnh khả năng hồi phục sau khó khăn, chứ không phải tránh được mọi tác động.",
    "little garden": "Cụm từ này chỉ khoảnh đất nhỏ trồng cây bên lối đi. Little nói về kích thước, còn resilient nói về khả năng hồi phục của khu vườn sau cơn bão.",
    stay: "Trong ‘stay curious’, sau stay là một tính từ. Ở đây, từ này có nghĩa là giữ sự tò mò, không phải ở lại một chỗ.",
    "stay curious": "Đây là lời nhắc nhẹ nhàng hãy giữ mong muốn tìm hiểu. Câu tiếp theo mời người nghe nhìn ra cửa sổ và để ý đến những gì họ thấy.",
    "look out the window": "Người nói bảo người nghe ngắm cảnh bên ngoài qua cửa sổ tàu. Ở đây, ‘look out’ không mang nghĩa cảnh báo nguy hiểm.",
    "winds through": "Dòng sông không chảy theo đường thẳng. ‘Winds through’ tả dòng sông uốn lượn khi chảy qua thung lũng.",
    "at dusk": "Cụm từ đặt khung cảnh vào lúc chạng vạng, khi ánh sáng ban ngày đang tắt dần. At cho biết khi nào mọi thứ bắt đầu chậm lại.",
    curious: "Ở đây, curious nói về sự hứng thú và mong muốn tìm hiểu thêm về thế giới bên ngoài tàu. Trong câu này, từ này không có nghĩa là kỳ lạ.",
    valley: "Thung lũng là vùng đất thấp giữa những ngọn đồi mà dòng sông chảy qua. Từ này chỉ địa hình xung quanh, không phải bản thân dòng sông.",
    dusk: "Dusk là lúc chạng vạng, khi ánh sáng ban ngày dần tắt nhưng trời chưa tối hẳn. Phụ đề dùng thời điểm này để gợi cảm giác yên bình.",
    unavailable: "Hướng dẫn hiển thị câu hoặc phụ đề gốc chứa phần được chọn, nhưng không có phần giải thích chi tiết soạn sẵn cho những từ này."
  },
  "th-TH": {
    curiosity: "ผู้เล่าเรื่องออกจากถนนสายหลักเพราะอยากรู้ว่านอกเส้นทางที่คุ้นเคยมีอะไร ในวลี ‘curiosity led me’ ความอยากรู้อยากเห็นเป็นเหตุผลที่ทำให้ตัดสินใจเช่นนั้น",
    detour: "กลุ่มคนเปลี่ยนจากเส้นทางปกติไปใช้ทางที่ผ่านสถานีเก่า คำว่า detour หมายถึงการอ้อมไปอีกทาง ไม่ใช่จุดหมายปลายทาง",
    "change of plans": "กลุ่มคนตัดสินใจทำสิ่งที่ต่างจากที่วางแผนไว้ ในเรื่องนี้ การเปลี่ยนแผนทำให้พวกเขามีเวลาเดินเล่นริมแม่น้ำ",
    improvise: "เมื่อสะพานปิด กลุ่มคนก็ไปตามเส้นทางเดิมไม่ได้ พวกเขาไม่ได้เตรียมทางเลือกไว้ จึงต้องคิดหาวิธีแก้ปัญหาเฉพาะหน้า",
    resilient: "สวนเล็ก ๆ ผ่านพายุมาได้และยังเติบโตต่อไป คำว่า resilient เน้นความสามารถในการฟื้นตัวหลังเจออุปสรรค ไม่ได้หมายความว่าไม่เคยได้รับผลกระทบ",
    "little garden": "วลีนี้หมายถึงพื้นที่เล็ก ๆ ที่ปลูกต้นไม้อยู่ข้างทางเดิน คำว่า little บอกขนาด ส่วน resilient บอกว่าสวนฟื้นตัวได้หลังพายุ",
    stay: "ใน ‘stay curious’ คำว่า stay ตามด้วยคำคุณศัพท์ ตรงนี้หมายถึงให้คงความอยากรู้อยากเห็นไว้ ไม่ใช่อยู่ในสถานที่เดิม",
    "stay curious": "เป็นคำชวนให้รักษาความอยากเรียนรู้เอาไว้ บรรทัดถัดมาชวนให้มองออกไปนอกหน้าต่างและสังเกตสิ่งที่เห็น",
    "look out the window": "ผู้พูดขอให้มองวิวข้างนอกผ่านหน้าต่างรถไฟ คำว่า ‘look out’ ในที่นี้ไม่ได้เตือนให้ระวังอันตราย",
    "winds through": "แม่น้ำไม่ได้ไหลเป็นเส้นตรง วลี ‘winds through’ บรรยายว่าแม่น้ำไหลคดเคี้ยวอย่างไรขณะผ่านหุบเขา",
    "at dusk": "วลีนี้บอกว่าเหตุการณ์เกิดขึ้นในช่วงพลบค่ำ เมื่อแสงแดดเริ่มจางลง คำว่า at ชี้ว่าทุกอย่างเริ่มช้าลงเมื่อใด",
    curious: "ในที่นี้ curious หมายถึงสนใจและอยากรู้จักโลกนอกหน้าต่างรถไฟให้มากขึ้น ไม่ได้หมายถึงแปลกหรือผิดปกติ",
    valley: "Valley คือพื้นที่ต่ำระหว่างเนินเขาที่แม่น้ำไหลผ่าน คำนี้หมายถึงพื้นที่โดยรอบ ไม่ใช่ตัวแม่น้ำ",
    dusk: "Dusk หมายถึงช่วงพลบค่ำที่แสงกลางวันกำลังจางลง แต่ยังไม่มืดสนิท คำบรรยายใช้ช่วงเวลานี้เพื่อสื่อบรรยากาศที่สงบ",
    unavailable: "คู่มือแสดงประโยคหรือคำบรรยายต้นฉบับของข้อความที่เลือกได้ แต่ไม่มีคำอธิบายโดยละเอียดที่เตรียมไว้สำหรับคำเหล่านี้"
  }
} satisfies Record<string, Record<ExplanationKey, string>>;

export function practiceExplanationNotes(canonical: string, locale: string) {
  const key = Object.hasOwn(ENGLISH, canonical) ? canonical as ExplanationKey : "unavailable";
  const language = Object.hasOwn(DETAILED, locale) ? locale as keyof typeof DETAILED : "en-US";
  const [english, simpleEnglish, example] = ENGLISH[key];
  const detail = DETAILED[language][key];
  return { english, simpleEnglish, localized: example ? `${detail}\n\n> ${example}` : detail };
}
