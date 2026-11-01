  // MYP subject groups and their four assessment criteria (each marked 0-8), from the MYP subject guides.
  const MYP_GROUPS = {
    "Language and literature": ["Analysing", "Organizing", "Producing text", "Using language"],
    "Language acquisition": ["Listening", "Reading", "Speaking", "Writing"],
    "Individuals and societies": ["Knowing and understanding", "Investigating", "Communicating", "Thinking critically"],
    "Sciences": ["Knowing and understanding", "Inquiring and designing", "Processing and evaluating", "Reflecting on the impacts of science"],
    "Mathematics": ["Knowing and understanding", "Investigating patterns", "Communicating", "Applying mathematics in real-life contexts"],
    "Arts": ["Investigating", "Developing", "Creating or performing", "Evaluating"],
    "Physical and health education": ["Knowing and understanding", "Planning for performance", "Applying and performing", "Reflecting and improving performance"],
    "Design": ["Inquiring and analysing", "Developing ideas", "Creating the solution", "Evaluating"],
  };
  // The IB's general 1-7 conversion of the criterion total (0-32). Indicative: schools make a
  // best-fit judgement, and MYP5 eAssessment boundaries are set by the IB each session.
  const MYP_BOUNDS = [[1, 1, 5], [2, 6, 9], [3, 10, 14], [4, 15, 18], [5, 19, 23], [6, 24, 27], [7, 28, 32]];
  const MYP_DESC = { 1: "Very limited", 2: "Limited", 3: "Acceptable (some gaps)", 4: "Good general understanding", 5: "Generally high-quality", 6: "High-quality, occasionally innovative", 7: "High-quality, frequently innovative" };
  const mypGrade = (total) => (total <= 0 ? 0 : (MYP_BOUNDS.find(([, lo, hi]) => total >= lo && total <= hi) || [7])[0]);
