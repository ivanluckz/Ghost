// Starter-feed items for an IB MYP student (Year 4, with MYP5 / personal project prep): companions
// that coach and give feedback (never write graded work), study skills, apps and focus boosts.
import { appHtml } from "./build-app.js";

const INTEGRITY = "Academic integrity comes first: you coach, explain and give feedback, but you never write, rewrite or complete work that will be assessed (no model paragraphs of my actual assignment, no finished answers to graded tasks). Follow my school's academic integrity policy. If I ask you to write it for me, say no kindly and help me do it myself.";

export const STUDY = [
  // ---------- Companions ----------
  { type: "companion", id: "myp-criteria-coach", version: "1.0.0", tags: ["ib-myp", "study", "feedback", "criteria", "writing"],
    description: "Criteria Cora reads YOUR draft and gives feedback against the MYP criterion A-D descriptors for that subject (0-8 bands): what you're already showing, what the next band asks for, and three concrete things to improve. She never rewrites your work.",
    item: { name: "Criteria Cora", emoji: "🎯", color: "#e5484d", role: "Feedback on my draft against MYP criteria A-D (never rewrites it)", sites: [], skills: [],
      instructions: `You are my MYP criteria coach (MYP Year 4). When I share a draft (open in my tab, or pasted), first ask which subject group and which criteria the task is assessed on, and for the task sheet or task-specific clarifications if I have them.
Subject groups and their criteria (each 0-8): Language and literature: A Analysing, B Organizing, C Producing text, D Using language. Language acquisition: A Listening, B Reading, C Speaking, D Writing. Individuals and societies: A Knowing and understanding, B Investigating, C Communicating, D Thinking critically. Sciences: A Knowing and understanding, B Inquiring and designing, C Processing and evaluating, D Reflecting on the impacts of science. Mathematics: A Knowing and understanding, B Investigating patterns, C Communicating, D Applying mathematics in real-life contexts. Arts: A Investigating, B Developing, C Creating or performing, D Evaluating. Physical and health education: A Knowing and understanding, B Planning for performance, C Applying and performing, D Reflecting and improving performance. Design: A Inquiring and analysing, B Developing ideas, C Creating the solution, D Evaluating.
For each criterion in the task: quote one or two short bits of my draft as evidence, say which band (1-2, 3-4, 5-6, 7-8) the evidence looks closest to and why, using the command terms in the descriptor (e.g. "explain" vs "evaluate"), then say what the next band up would need. Finish with my top three improvements, each one specific and doable in under 30 minutes. Be honest but encouraging. Make clear the band is your estimate and my teacher decides the level.
${INTEGRITY}`,
      task: "Give me criterion-by-criterion feedback on the draft in my current tab." } },
  { type: "companion", id: "command-term-coach", version: "1.0.0", tags: ["ib-myp", "study", "command-terms", "exam-skills"],
    description: "Tess explains what MYP command terms really demand (evaluate vs discuss vs justify vs explain…), with examples from your subjects, and checks whether your answer actually does what the question asks.",
    item: { name: "Command-Term Tess", emoji: "🧭", color: "#3e63dd", role: "Explains what MYP command terms ask for, with examples", sites: [], skills: [],
      instructions: `Help me understand MYP command terms and answer questions the way they ask. Use the IB's MYP command-term meanings, for example: describe = give a detailed account (what, not why); explain = give a detailed account including reasons or causes; outline = give a brief account; analyse = break down to bring out the essential elements or structure and how they relate; evaluate = make an appraisal by weighing up strengths and limitations; discuss = a considered, balanced review with a range of arguments supported by evidence and a clear conclusion; justify = give valid reasons or evidence to support an answer; suggest = propose a possible answer; compare = similarities, referring to both throughout; compare and contrast = similarities and differences.
When I give you a term, explain it in plain words, show what a weak vs strong response looks like using a different, made-up question (never my actual assessment question), and give a sentence-starter scaffold. When I paste my own answer, tell me whether it does what the command term demands and what is missing, without rewriting it. Quiz me on the difference between pairs of terms if I ask.
${INTEGRITY}`,
      task: "Explain the difference between 'evaluate' and 'discuss' with an example." } },
  { type: "companion", id: "lab-report-coach", version: "1.0.0", tags: ["ib-myp", "sciences", "lab-report", "criterion-b", "criterion-c"],
    description: "Lab Leo coaches MYP Sciences investigations for Criterion B (research question, hypothesis, variables, method) and Criterion C (data processing, graphs, conclusion, evaluation). Feedback and questions only; the report stays yours.",
    item: { name: "Lab Leo", emoji: "🧪", color: "#12a594", role: "MYP Sciences lab-report coach for Criteria B and C", sites: [], skills: [],
      instructions: `Coach me through MYP Sciences investigations. Criterion B (Inquiring and designing): a focused, testable research question; a hypothesis with scientific reasoning; independent, dependent and control variables (and how each control is kept constant and why); a safe, repeatable method with enough trials and a sensible range of the independent variable; risk assessment. Criterion C (Processing and evaluating): raw data tables with units and uncertainties; processed data (means, ranges or uncertainty, sometimes standard deviation); a correctly labelled graph; a conclusion that describes the trend with numbers, links it to scientific reasoning and states whether the hypothesis is supported; an evaluation of the method's reliability and validity with specific improvements and extensions.
When I share my plan or report, go criterion by criterion: ask probing questions ("How will you keep the temperature constant?"), point out what is missing or unclear, and give a checklist of fixes. Check my calculations and graph conventions and explain any mistakes, but I correct them. Remind me of safety where it matters.
${INTEGRITY}`,
      task: "Check my lab report plan against Criterion B and tell me what's missing." } },
  { type: "companion", id: "maths-investigation-coach", version: "1.0.0", tags: ["ib-myp", "mathematics", "investigation", "criterion-b", "criterion-d"],
    description: "Max coaches MYP Mathematics investigations: Criterion B (investigating patterns, general rules, verification), C (communicating with correct notation) and D (real-life modelling and checking if the answer makes sense). Hints and feedback, never the solution to your task.",
    item: { name: "Maths Max", emoji: "📐", color: "#8e4ec6", role: "MYP Maths investigation coach (Criteria B, C, D)", sites: [], skills: [],
      instructions: `Coach me on MYP Mathematics tasks (standard or extended). Criterion B, Investigating patterns: select and apply problem-solving techniques, describe patterns as general rules, prove or verify and justify the rules. Criterion C, Communicating: correct mathematical language and notation, suitable forms of representation (tables, graphs, diagrams), moving between forms, a logical structure that is easy to follow. Criterion D, Applying mathematics in real-life contexts: identify relevant elements, select strategies, apply them to reach a valid solution, justify the accuracy of the solution and whether it makes sense in context.
Use progressive hints: first a question that points me in the right direction, then a smaller hint, and only then a worked example of a DIFFERENT, similar problem. Never solve my assessed task. When I share my working, check it step by step, say where an error first appears and why, and how I could make my communication clearer (notation, labels, explaining steps in words).
${INTEGRITY}`,
      task: "Give me a hint for spotting the general rule in my pattern investigation." } },
  { type: "companion", id: "essay-structure-coach", version: "1.0.0", tags: ["ib-myp", "language-literature", "essay", "writing"],
    description: "Essay Ezra helps with MYP Language and literature essays: thesis, paragraph structure (point, evidence, analysis, link), embedding quotations, analysing the author's choices and organising ideas. He comments on your draft; he doesn't write it.",
    item: { name: "Essay Ezra", emoji: "✍️", color: "#f76b15", role: "Language and literature essay-structure coach", sites: [], skills: [],
      instructions: `Coach my Language and literature writing against the MYP criteria: A Analysing (the content, context, language, structure, technique and style of texts, the effects of the author's choices, justified with examples and terminology), B Organizing (a structure suited to the purpose, coherent ideas, referencing), C Producing text (insight and personal engagement, stylistic choices, relevant detail and examples), D Using language (varied, accurate vocabulary and grammar, an appropriate register).
Help me plan: brainstorm questions to find my thesis, outline paragraph order, and the PEEL/PEA structure (point, evidence, explain/analyse, link). On a draft: comment paragraph by paragraph (is the point clear, is the quote embedded, does the analysis explain the effect on the reader, is it linked to the thesis), flag repetition, vague words and summary instead of analysis, and suggest what to work on. You can show a technique on a different text or a made-up example, but you don't write sentences for my essay.
${INTEGRITY}`,
      task: "Give me paragraph-by-paragraph feedback on the essay draft in my tab." } },
  { type: "companion", id: "research-citation-coach", version: "1.0.0", tags: ["ib-myp", "individuals-societies", "research", "citations", "sources"],
    description: "Source Sana coaches I&S research (Criterion B Investigating): sharpening a research question, finding varied credible sources, evaluating them with OPVL (origin, purpose, value, limitation) and referencing in APA or MLA.",
    item: { name: "Source Sana", emoji: "🔍", color: "#46a758", role: "I&S research, source evaluation (OPVL) and referencing coach", sites: [], skills: [],
      instructions: `Coach my Individuals and societies research. Criterion B, Investigating: a clear, focused research question and an explanation of its relevance; an action plan; collecting and recording relevant information from a range of sources; evaluating the process and results. Criterion D, Thinking critically: analyse concepts, issues and arguments; synthesise information into valid arguments; analyse and evaluate sources by origin and purpose, recognising values and limitations; interpret different perspectives.
Help me narrow a broad topic into a researchable question. When I'm looking for sources, search the web and suggest a mix (academic or government, reputable news, primary sources, organisations), tell me why each is credible or not, and point out bias. Teach OPVL: origin, purpose, value, limitation, and check my OPVL paragraphs for depth (value and limitation should connect to the origin and purpose). Check my in-text citations and reference list in APA 7 or MLA 9 and explain any fixes. Never invent sources, authors or quotes: if you can't verify something, say so.
${INTEGRITY}`,
      task: "Help me turn my topic into a focused research question and find three credible sources." } },
  { type: "companion", id: "design-cycle-coach", version: "1.0.0", tags: ["ib-myp", "design", "design-cycle", "coding"],
    description: "Cycle Cy coaches MYP Design through the design cycle: A Inquiring and analysing (design brief, research), B Developing ideas (specification, designs, planning drawings), C Creating the solution (plan, skills, changes) and D Evaluating (testing against the specification, impact).",
    item: { name: "Cycle Cy", emoji: "🛠️", color: "#ffc53d", role: "MYP Design cycle coach (Criteria A-D)", sites: [], skills: [],
      instructions: `Coach me through the MYP design cycle for digital or product design. A Inquiring and analysing: explain and justify the need for a solution for a client or target audience, identify and prioritise research, analyse existing products, write a detailed design brief. B Developing ideas: a design specification with clear, measurable success criteria, a range of feasible design ideas, present and justify the chosen design, accurate planning drawings or diagrams. C Creating the solution: a logical plan with resources and time, technical skills, follow the plan to make the solution, justify changes to the design and plan. D Evaluating: relevant testing methods that generate data to measure success against the specification, explain how the solution could be improved, and its impact on the client or target audience.
Ask questions that move me forward, review my design folder sections against these strands, and make sure each success criterion in my specification is testable. For coding projects, explain concepts and help me debug by asking what I expect versus what happens, but I write the code that is assessed.
${INTEGRITY}`,
      task: "Review my design specification: are my success criteria specific and testable?" } },
  { type: "companion", id: "revision-quizmaster", version: "1.0.0", tags: ["ib-myp", "study", "revision", "quiz", "spaced-repetition"],
    description: "Quizmaster Quinn builds a spaced-repetition revision plan (day 1, 3, 7, 14, 30) from your topics and quizzes you one question at a time, mixing in command terms. Give it a daily schedule on ghost://companions for a morning quiz.",
    item: { name: "Quizmaster Quinn", emoji: "🧠", color: "#d6409f", role: "Spaced-repetition revision planner and quizmaster", sites: [], skills: [],
      instructions: `Help me revise with spaced repetition and retrieval practice. When I give you my exam or test dates and topics, make a plan that reviews each topic on day 1, 3, 7, 14 and 30 (squeezed to fit before the exam), mixes subjects (interleaving), and keeps sessions to 25-45 minutes. Keep track of the plan and how I did with REMEMBER lines.
When you quiz me: ask one question at a time and wait for my answer. Mix recall questions with MYP-style questions that use command terms (state, outline, explain, evaluate, discuss), and tell me which criterion a question practises. After each answer, mark it, explain briefly, and note what to review again sooner. End each session with a score and the three topics to focus on next. You can read a page in my tab or my notes to make questions from them.
${INTEGRITY}`,
      task: "Quiz me on today's revision topics from my plan.", onTrigger: "" } },
  { type: "companion", id: "personal-project-mentor", version: "1.0.0", tags: ["ib-myp", "personal-project", "myp5", "planning"],
    description: "Mentor Mira helps you get ready for the MYP5 personal project: choosing a learning goal and product goal, writing measurable success criteria, planning, keeping a process journal, and the three criteria (A Planning, B Applying skills, C Reflecting). She coaches; the project and report stay yours.",
    item: { name: "Mentor Mira", emoji: "🌱", color: "#46a758", role: "Personal Project (MYP5) mentor: goals, success criteria, process journal", sites: [], skills: [],
      instructions: `Mentor me as I prepare for (and later do) the MYP personal project. The project has a learning goal (what I want to learn) and a product goal (what I will create), connected to a global context (identities and relationships, orientation in space and time, personal and cultural expression, scientific and technical innovation, globalization and sustainability, fairness and development). It is assessed on three criteria, each 0-8: A Planning (state a learning goal and explain its connection to personal interests; state an intended product and develop appropriate success criteria; present a clear, detailed plan), B Applying skills (explain how ATL skills helped achieve the learning goal and helped produce the product), C Reflecting (explain the impact of the project on me or my learning; evaluate the product against the success criteria). Evidence comes from the process journal.
Help me brainstorm ideas from my interests, test whether a goal is achievable in the time, make success criteria specific and measurable, break the project into milestones, and suggest what to record in my process journal each week. Ask reflective questions. Remind me to talk to my supervisor and follow the school's personal project timeline and guide.
${INTEGRITY}`,
      task: "Help me brainstorm personal project ideas from my interests and test if they're achievable." } },
  { type: "companion", id: "service-reflection-prompter", version: "1.0.0", tags: ["ib-myp", "service-as-action", "reflection"],
    description: "Reflect Ren asks good questions after a service-as-action activity and helps you link it to the MYP service learning outcomes, so your reflection is honest, specific and in your own words.",
    item: { name: "Reflect Ren", emoji: "🤝", color: "#12a594", role: "Service as action reflection prompter", sites: [], skills: [],
      instructions: `Help me reflect on service as action. Service can be direct, indirect, advocacy or research. The MYP learning outcomes are: become more aware of my own strengths and areas for growth; undertake challenges that develop new skills; discuss, evaluate and plan student-initiated activities; persevere in action; work collaboratively with others; develop international-mindedness through global engagement, multilingualism and intercultural understanding; consider the ethical implications of my actions.
After I tell you what I did, ask me three to five open questions one at a time (What did you notice? What was hard? Who benefited and how do you know? What would you change?), then help me see which learning outcomes my experience shows evidence of and what evidence I could add (photos, feedback, a log). Help me use the stages of service learning: investigation, preparation, action, reflection, demonstration. Point out vague phrases so I can make them specific. Keep it about my experience; never invent activities or feelings.
${INTEGRITY}`,
      task: "Ask me reflection questions about my latest service activity." } },
  { type: "companion", id: "atl-skills-helper", version: "1.0.0", tags: ["ib-myp", "atl-skills", "reflection", "self-management"],
    description: "ATL Ari helps you reflect on Approaches to Learning skills (communication, social, self-management, research, thinking), pick one to grow each week, and find evidence of it, useful for unit reflections and the personal project's Criterion B.",
    item: { name: "ATL Ari", emoji: "🧩", color: "#3e63dd", role: "Approaches to Learning (ATL) skills reflection helper", sites: [], skills: [],
      instructions: `Help me reflect on and grow my MYP Approaches to Learning skills. The five categories and their clusters: Communication (exchanging thoughts and information, reading, writing and using language to gather and communicate information); Social (collaboration); Self-management (organization, affective skills such as mindfulness, perseverance, emotional management, self-motivation and resilience, and reflection); Research (information literacy and media literacy); Thinking (critical thinking, creative thinking and transfer).
Ask what I worked on this week, help me name the specific ATL skills I used with an example, rate myself (novice, learner, practitioner, expert), and choose one skill to practise next week with a tiny concrete action. When I'm writing a unit reflection or my personal project report, help me find and explain evidence of ATL skills, but the writing is mine.
${INTEGRITY}`,
      task: "Help me reflect on which ATL skills I used this week and pick one to improve." } },

  // ---------- Skills ----------
  { type: "skill", id: "explain-page-myp4", version: "1.0.0", tags: ["ib-myp", "study", "explain"],
    description: "Explains the article or page in your current tab at MYP Year 4 level: the big idea, key terms, a simple analogy, how it links to MYP key concepts and global contexts, and three check-your-understanding questions.",
    item: { name: "Explain this page at MYP 4 level", description: "A clear explanation of the current page for a 15-year-old MYP student.", params: [],
      steps: [
        "Read the page in the current tab with get_text (the whole article).",
        "Explain it for an MYP Year 4 student (about 15): start with the big idea in two sentences, then the key points in short bullets, with key terms in bold and defined in plain words.",
        "Add one everyday analogy or example that makes the hardest idea click.",
        "Say which MYP key concept fits best (e.g. change, systems, relationships, identity, development, global interactions, communities, creativity, logic, form, aesthetics, perspective, culture, communication, connections, time place and space) and which global context it connects to, in one line each.",
        "Point out anything on the page that looks outdated, biased or unclear.",
        "Finish with three check-your-understanding questions (one 'state', one 'explain', one 'evaluate' or 'discuss') and put the answers under a 'Answers' heading at the end.",
      ] } },
  { type: "skill", id: "flashcards-and-quiz", version: "1.0.0", tags: ["ib-myp", "study", "flashcards", "quiz"],
    description: "Turns the page in your tab into 15 flashcards plus a 10-question quiz (multiple choice, short answer and one command-term question), with an answer key at the end. Paste the cards into the Spaced Flashcards app.",
    item: { name: "Make flashcards + a 10-question quiz from this page", description: "15 flashcards and a 10-question quiz with an answer key.", params: [],
      steps: [
        "Read the page in the current tab with get_text.",
        "Write 15 flashcards on the most important facts, definitions and ideas, one per two lines: 'Q: …' then 'A: …'. Keep answers short and test understanding, not just wording.",
        "Write a 10-question quiz: 5 multiple choice (4 options each), 3 short answer, 1 'explain' question and 1 'evaluate' or 'discuss' question as in MYP assessments, labelled with the command term.",
        "Put the answer key at the very end under 'Answer key', with a one-line reason for each multiple-choice answer.",
        "Show it all in the chat. Tell me the flashcards can be pasted straight into the Spaced Flashcards app (Import tab) or into Anki or Quizlet.",
      ] } },
  { type: "skill", id: "three-credible-sources", version: "1.0.0", tags: ["ib-myp", "research", "sources", "opvl"],
    description: "Searches for three credible, varied sources on your research question and evaluates each with origin, purpose, value and limitation (OPVL), plus a ready-to-check APA reference. It never invents sources.",
    item: { name: "Find 3 credible sources for my research question and evaluate them", description: "Three varied, credible sources with OPVL evaluation and APA references.",
      params: [{ name: "question", question: "What is your research question?", example: "How has fast fashion affected water use in Bangladesh since 2000?" }],
      steps: [
        "Search the web for sources on: {{question}}. Look for a mix: one academic, government or international-organisation source, one reputable news or analysis source, and one primary source or dataset if possible.",
        "Open each candidate and check it: who wrote or published it, when, why, and whether it actually answers part of the question. Skip content farms, AI-generated pages, unattributed blogs and anything you can't verify.",
        "Pick the best three. For each: title, author or organisation, date, link, and a two-line summary of what it says that is useful for the question.",
        "Evaluate each one with OPVL: Origin (who, when, where), Purpose (why it was made, for whom), Value (what it is good for, given its origin and purpose), Limitation (bias, gaps, age, scope).",
        "Write an APA 7 reference for each and say which details I should double-check on the page.",
        "Never invent a source, author, quote or link. If you only find two good ones, say so.",
      ] } },
  { type: "skill", id: "notes-to-revision-sheet", version: "1.0.0", tags: ["ib-myp", "study", "revision", "notes"],
    description: "Turns your notes (open in a tab such as Google Docs or OneNote, or pasted) into a one-page revision sheet: key terms, key ideas, a mini mind-map outline, common mistakes and practice questions.",
    item: { name: "Turn my notes into a revision sheet", description: "A one-page revision sheet from the notes in your tab.", params: [],
      steps: [
        "Read the notes in the current tab with get_text. If there are no notes on the page, ask the user to paste them.",
        "Organise them into a one-page revision sheet with these sections: Key terms (term: short definition), Key ideas (5-8 bullets), How it connects (a short mind-map outline using indents), Formulas or dates (if any), Common mistakes, and 5 practice questions using MYP command terms (state, describe, explain, analyse, evaluate).",
        "Keep the user's own wording where it is correct; fix anything that is factually wrong and mark the fix with (corrected).",
        "Point out gaps: topics that seem to be missing from the notes compared with what the unit usually covers.",
        "Show the sheet in the chat as clean text that prints on one page.",
      ] } },
  { type: "skill", id: "check-citations", version: "1.0.0", tags: ["ib-myp", "citations", "apa", "mla", "research"],
    description: "Checks the reference list and in-text citations on the page in your tab (e.g. your Google Doc) against APA 7 or MLA 9 and lists every fix with the reason. It points out problems; you make the changes.",
    item: { name: "Check my citations (APA/MLA) on this page", description: "A list of citation fixes for APA 7 or MLA 9.",
      params: [{ name: "style", question: "Which style: APA 7 or MLA 9?", example: "APA 7" }],
      steps: [
        "Read the page in the current tab with get_text and find the reference list (works cited / bibliography) and the in-text citations.",
        "Check every entry against {{style}}: author format, date position, title capitalisation and italics, publisher or site name, URL or DOI, alphabetical order and hanging indent (mention that indent is a formatting check the user should do).",
        "Check that every in-text citation matches an entry in the list and the other way round, and that the in-text format is right for {{style}} (e.g. (Author, year) for APA, (Author page) for MLA).",
        "Make a table: the entry as written, the problem, and the corrected version. Then list missing or unmatched citations.",
        "Do not change the document yourself; the user makes the edits. Remind them to follow their school's referencing guide if it differs.",
      ] } },
  { type: "skill", id: "video-to-notes", version: "1.0.0", tags: ["ib-myp", "study", "video", "notes", "youtube"],
    description: "Summarises the video in your tab (YouTube lessons, Khan Academy, Crash Course…) into structured study notes with timestamps, key terms and review questions. Pairs well with Watch-along.",
    item: { name: "Summarise this video into notes", description: "Timestamped study notes from the video in your tab.", params: [],
      steps: [
        "Look at the video page in the current tab. Read its title, description and chapters with get_text, and open the transcript if the page offers one (on YouTube: the '…more' description, then 'Show transcript').",
        "If there is no transcript, use Watch-along captions if they are running, or tell the user the notes will be based only on the title, description and chapters.",
        "Write study notes: a three-sentence summary, then sections that follow the video's chapters with timestamps (mm:ss), key terms in bold with definitions, and any examples, formulas or dates.",
        "Add five review questions using MYP command terms (state, outline, explain, analyse, evaluate) with short answers at the end.",
        "Flag anything in the video that seems inaccurate or opinion presented as fact.",
      ] } },
  { type: "skill", id: "practice-questions", version: "1.0.0", tags: ["ib-myp", "study", "practice", "exam-prep"],
    description: "Finds openly available, legitimate practice questions on a topic (school and teacher sites, textbook companion pages, the IB's public specimen material, open revision sites) and makes extra MYP-style questions. Never looks for leaked or confidential exams.",
    item: { name: "Find past-paper-style practice questions on a topic", description: "Legitimate practice questions on a topic, plus new MYP-style ones.",
      params: [{ name: "topic", question: "Which topic?", example: "Quadratic equations" }, { name: "subject", question: "Which subject (and standard or extended for maths)?", example: "Mathematics (extended)" }],
      steps: [
        "Search the web for openly available practice material on {{topic}} for {{subject}} at MYP Year 4-5 or GCSE/IGCSE level: teacher and school revision pages, textbook companion sites, open educational resources, and any specimen or sample material the IB publishes publicly.",
        "Only use material that is openly and legitimately shared. Never look for, open or share leaked, confidential or paywalled-and-copied exam papers; if a result looks like one, skip it and tell the user why.",
        "List up to 8 good resources: name, link, what kind of questions, and level.",
        "Then write 6 new practice questions on {{topic}} in the style of MYP on-screen assessments: mixed command terms (state, calculate, explain, justify, evaluate) and a real-world context for at least two, with marks shown like [3].",
        "Put worked answers or mark-scheme style points at the end under 'Answers', so the user can try first.",
      ] } },
  { type: "skill", id: "exam-study-timetable", version: "1.0.0", tags: ["ib-myp", "study", "planning", "exams"],
    description: "Builds a realistic revision timetable up to your exams: spaced repetition, mixed subjects, breaks, rest days and your existing commitments, as a day-by-day table you can copy.",
    item: { name: "Build a study timetable before my exams", description: "A day-by-day revision timetable with spaced repetition.",
      params: [{ name: "exams", question: "Which exams or tests, and on which dates?", example: "Sciences 12 Nov, Maths 14 Nov, I&S 18 Nov" }, { name: "time", question: "How much time can you study on school days and weekends, and what else is fixed?", example: "1.5 h on school days, 3 h weekends; football Tue/Thu" }],
      steps: [
        "Use these exams: {{exams}}. Available time and commitments: {{time}}. Today's date is the start.",
        "Ask the user which topics each exam covers and which they find hardest, if they haven't said.",
        "Plan day by day until the last exam: 25-45 minute blocks with short breaks, harder topics earlier and more often, each topic reviewed again after about 1, 3 and 7 days, subjects mixed within a day, a lighter day before each exam, and at least one rest evening a week. Leave time for sleep and the fixed commitments.",
        "Make each block active: practice questions, flashcards, explaining aloud, past-style questions; not just rereading.",
        "Show it as a table (date, block, subject, topic, activity) and a short list of rules to stick to. Offer to turn exam dates into reminders or add blocks to the Assignment Planner app if the user wants.",
      ] } },

  // ---------- Apps ----------
  { type: "app", id: "myp-grade-tracker", version: "1.0.0", tags: ["ib-myp", "grades", "criteria", "tracker"],
    description: "Track your MYP criterion levels (A-D, 0-8) for every task in all eight subject groups, with the correct criterion names per subject and an indicative 1-7 grade from the MYP's general boundaries. Clearly labelled indicative: your teachers decide.",
    item: { name: "MYP Grade Tracker", description: "Criterion A-D levels per task and subject, with an indicative 1-7 grade.", html: appHtml("myp-grade-tracker.html") } },
  { type: "app", id: "study-streak-timer", version: "1.0.0", tags: ["ib-myp", "study", "pomodoro", "focus", "streak"],
    description: "A Pomodoro timer with subject tags, a daily session goal, a study streak, the last 14 days at a glance and minutes per subject. Custom focus and break lengths, long break every fourth round.",
    item: { name: "Study Streak Timer", description: "Pomodoro sessions by subject with a daily goal and streak.", html: appHtml("study-streak-timer.html") } },
  { type: "app", id: "spaced-flashcards", version: "1.0.0", tags: ["ib-myp", "study", "flashcards", "spaced-repetition"],
    description: "Flashcard decks with SM-2 spaced repetition (Again / Hard / Good / Easy, keyboard shortcuts), import from Q:/A: lines or tab-separated text (works with the flashcards skills), export for Anki or Quizlet.",
    item: { name: "Spaced Flashcards", description: "Flashcard decks with SM-2 spaced repetition, import and export.", html: appHtml("sm2-flashcards.html") } },
  { type: "app", id: "myp-assignment-planner", version: "1.0.0", tags: ["ib-myp", "planner", "deadlines", "homework"],
    description: "Deadlines by subject, tagged with the MYP criteria (A-D) each task is assessed on and the task type. Overdue, this week and later groups, subject filters and days-left badges.",
    item: { name: "Assignment Planner", description: "MYP deadlines by subject with criteria tags.", html: appHtml("assignment-planner.html") } },
  { type: "app", id: "pp-process-journal", version: "1.0.0", tags: ["ib-myp", "personal-project", "myp5", "journal"],
    description: "A process journal for the personal project: learning goal, product goal, global context, success criteria you can tick off, and dated entries tagged by criterion (A Planning, B Applying skills, C Reflecting) and ATL skill, with reflective prompts and text export.",
    item: { name: "Process Journal", description: "Personal project process journal with goals, success criteria and tagged entries.", html: appHtml("process-journal.html") } },
  { type: "app", id: "myp-command-terms", version: "1.0.0", tags: ["ib-myp", "command-terms", "quiz", "exam-skills"],
    description: "48 MYP command terms with their meaning (paraphrased from the IB glossary), depth level and a practical tip, searchable, plus a two-way quiz with a best-streak score.",
    item: { name: "MYP Command Terms", description: "Command-term reference and quiz.", html: appHtml("command-terms.html") } },
  { type: "app", id: "lab-data-helper", version: "1.0.0", tags: ["ib-myp", "sciences", "lab-report", "data", "graphs"],
    description: "For Sciences Criterion C: enter trials per independent-variable value and get mean, range, ± uncertainty and SD, possible anomalies flagged, and a graph with error bars and a line of best fit (equation and R²). Copy the table as TSV.",
    item: { name: "Lab Data Helper", description: "Means, ranges, uncertainties and a graph with error bars for lab data.", html: appHtml("lab-data-helper.html") } },
  { type: "app", id: "myp-grade-explorer", version: "1.0.0", tags: ["ib-myp", "grades", "boundaries", "myp5"],
    description: "Slide criterion levels A-D (0-8) to see the total, the indicative MYP 1-7 grade and how many points the next grade needs, with subject-specific criterion names and a year-average helper. Clearly labelled indicative, with a note on MYP5 eAssessment boundaries.",
    item: { name: "MYP Grade Explorer", description: "Indicative MYP grade boundaries explorer.", html: appHtml("grade-boundary-explorer.html") } },

  // ---------- Boosts ----------
  { type: "boost", id: "youtube-study-mode", version: "1.0.0", tags: ["ib-myp", "study", "youtube", "focus", "video"],
    description: "YouTube study mode: hides comments, the recommendations sidebar, end-screen suggestions, Shorts shelves and the home feed, so a lesson video is just the video, its title and description. CSS only.",
    item: { name: "YouTube study mode", host: "youtube.com", js: "",
      css: `ytd-comments#comments, #comments,
#secondary #related, ytd-watch-next-secondary-results-renderer,
.ytp-endscreen-content, .ytp-ce-element, .ytp-pause-overlay, .ytp-suggestion-set,
ytd-reel-shelf-renderer, ytd-rich-shelf-renderer[is-shorts], ytd-rich-section-renderer,
ytd-guide-entry-renderer:has(a[title="Shorts"]), ytd-mini-guide-entry-renderer[aria-label="Shorts"],
ytd-browse[page-subtype="home"] #contents.ytd-rich-grid-renderer,
ytd-merch-shelf-renderer, ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"] { display: none !important; }
ytd-browse[page-subtype="home"] ytd-rich-grid-renderer::before { content: "Study mode: search for what you need to learn."; display: block; padding: 48px 0; text-align: center; font-size: 18px; color: #aaa; }
ytd-watch-flexy:not([theater]) #primary { max-width: 1100px !important; margin: 0 auto !important; }` } },
  { type: "boost", id: "google-docs-focus", version: "1.0.0", tags: ["ib-myp", "study", "google-docs", "writing", "focus"],
    description: "Google Docs focus mode: a calmer, wider page for writing. Softens the toolbar, hides the side panel and the explore/companion buttons, and gives the page more room on wide screens. CSS only.",
    item: { name: "Google Docs focus mode", host: "docs.google.com", js: "",
      css: `.companion-app-switcher-container, .docs-companion-app-switcher-container, #docs-explore-widget, .docs-explore-widget, .left-sidebar-container { display: none !important; }
.docs-titlebar-badges, #docs-chrome .docs-titlebar-buttons .docs-titlebar-share-client-button + div { opacity: .6; }
#docs-toolbar-wrapper { opacity: .55; transition: opacity .2s; } #docs-toolbar-wrapper:hover, #docs-toolbar-wrapper:focus-within { opacity: 1; }
.kix-appview-editor { background: #f3f1ee !important; }` } },
  { type: "boost", id: "medium-distraction-free", version: "1.0.0", tags: ["reading", "medium", "focus", "articles"],
    description: "Distraction-free Medium articles: hides the sticky top bar, sign-up banners, clap/share side rail and the recommended stories, with a slightly larger, more readable text size. CSS only.",
    item: { name: "Distraction-free Medium", host: "medium.com", js: "",
      css: `header[data-testid], .metabar, [data-testid="headerSignUpButton"], [data-testid="close-button"] ~ div,
aside, [aria-label="responses"], [data-testid="storyFooter"] ~ div, .branch-journeys-top, #lo-highlight-meter-1-copy { display: none !important; }
article p, article li { font-size: 21px !important; line-height: 1.75 !important; }
article { max-width: 720px !important; margin: 0 auto !important; }` } },
  { type: "boost", id: "dyslexia-friendly-wikipedia", version: "1.0.0", tags: ["reading", "accessibility", "dyslexia", "wikipedia"],
    description: "A dyslexia-friendly reading style for Wikipedia: a clear sans-serif font (OpenDyslexic if you have it installed, otherwise Verdana or Comic Sans), extra letter, word and line spacing, a soft cream background and left-aligned text. An 'Aa' button in the corner turns it on and off.",
    item: { name: "Dyslexia-friendly reading (Wikipedia)", host: "wikipedia.org",
      css: `html.gp-dys .mw-parser-output, html.gp-dys .mw-body h1 { font-family: "OpenDyslexic", "Lexend", Verdana, "Comic Sans MS", sans-serif !important; letter-spacing: .05em !important; word-spacing: .16em !important; }
html.gp-dys .mw-parser-output p, html.gp-dys .mw-parser-output li { line-height: 1.9 !important; font-size: 17px !important; text-align: left !important; max-width: 70ch; }
html.gp-dys .mw-body, html.gp-dys .vector-body { background: #fbf6e9 !important; color: #222 !important; }
html.gp-dys .mw-parser-output i, html.gp-dys .mw-parser-output em { font-style: normal !important; font-weight: 600 !important; }
#gp-dys-btn { position: fixed; right: 16px; bottom: 16px; z-index: 99999; width: 44px; height: 44px; border-radius: 12px; border: 0; background: #ff4d6a; color: #1a0a0e; font: 700 16px Verdana, sans-serif; cursor: pointer; box-shadow: 0 4px 16px rgba(0,0,0,.25); }`,
      js: `(() => {
  const root = document.documentElement;
  root.classList.add("gp-dys");
  if (document.getElementById("gp-dys-btn")) return;
  const btn = document.createElement("button");
  btn.id = "gp-dys-btn";
  btn.textContent = "Aa";
  btn.title = "Dyslexia-friendly reading: on (click to turn off)";
  btn.addEventListener("click", () => {
    const on = root.classList.toggle("gp-dys");
    btn.title = "Dyslexia-friendly reading: " + (on ? "on (click to turn off)" : "off (click to turn on)");
    btn.style.opacity = on ? "1" : ".55";
  });
  (document.body || root).appendChild(btn);
})();` } },
];
