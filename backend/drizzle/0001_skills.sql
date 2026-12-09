-- The eight official SAT domains and the five skills under them. Questions are tagged with these codes.
INSERT INTO "skills" ("code", "label", "subject", "parent_code", "sort_order") VALUES
  ('algebra',                       'Algebra',                            'math',    NULL, 1),
  ('advanced_math',                 'Advanced Math',                      'math',    NULL, 2),
  ('problem_solving_data_analysis', 'Problem-Solving and Data Analysis',  'math',    NULL, 3),
  ('geometry_trigonometry',         'Geometry and Trigonometry',          'math',    NULL, 4),
  ('information_and_ideas',         'Information and Ideas',              'english', NULL, 1),
  ('craft_and_structure',           'Craft and Structure',                'english', NULL, 2),
  ('expression_of_ideas',           'Expression of Ideas',                'english', NULL, 3),
  ('standard_english_conventions',  'Standard English Conventions',       'english', NULL, 4);
--> statement-breakpoint
INSERT INTO "skills" ("code", "label", "subject", "parent_code", "sort_order") VALUES
  ('inference',           'Inference',            'english', 'information_and_ideas',        1),
  ('command_of_evidence', 'Command of Evidence',  'english', 'information_and_ideas',        2),
  ('vocab_in_context',    'Words in Context',     'english', 'craft_and_structure',          1),
  ('transitions',         'Transitions',          'english', 'expression_of_ideas',          1),
  ('grammar',             'Grammar and Usage',    'english', 'standard_english_conventions', 1);
