// Alignment bot: orchestrates the steps downstream of AlignmentMakeSimilars.bulkSimilars.
// split (case + plural) -> validate exacts (checkbox jsTree grouped by source) -> equivalentClass -> non-exacts.
// BotEngineClass is a core SLS module, imported by absolute path (the plugin is served under /plugins/).
import BotEngineClass from "/vocables/modules/bots/_botEngineClass.js";
import AlignmentWorkflow from "./alignWorkflow.js";


var Alignment_bot = (function () {
    var self = {};
    self.myBotEngine = new BotEngineClass();

    /**
     * CSV columns for the AI-classification exports (real source/target names + ai category + reason).
     * @param {string} fromSource - Source-from name.
     * @param {string} targetSource - Target source name.
     * @returns {Array} [{ header, field }].
     */
    function aiCsvColumns(fromSource, targetSource) {
        return [
            {header: fromSource || "source", field: "srcLabel"},
            {header: targetSource || "target", field: "tgtLabel"},
            {header: "ai category", field: "category"},
            {header: "reason", field: "reason"},
        ];
    }

    // screens shown by the steps, in order, each tagged with the engine index of the step that showed it
    self.stepScreens = [];
    // async step whose answer is awaited, dropped by a back click so a late answer cannot move the bot
    self.pendingStep = null;

    // the engine returns to the choice before the last one: from a step running or waiting for a click,
    // that skips the choice which launched it
    self.myBotEngine.previousStep = function () {
        var history = self.myBotEngine.history;
        var lastChoiceIndex = history.step[history.step.length - 1];
        if (lastChoiceIndex !== history.currentIndex) {
            history.step.push(history.currentIndex);
        }
        self.pendingStep = null;
        BotEngineClass.prototype.previousStep.call(self.myBotEngine);
        self.restoreStepScreen();
    };

    // recorded so a back click can bring the screen back
    self.showStepScreen = function (sectionDivId, renderActions) {
        self.stepScreens.push({
            engineStepIndex: self.myBotEngine.history.currentIndex,
            sectionDivId: sectionDivId,
            renderActions: renderActions,
        });
        self.restoreStepScreen();
    };

    self.getNonExactKey = function () {
        var pairKeys = self.params.nonExact.map(function (pair) {
            return pair.srcUri + "|" + pair.tgtUri;
        });
        // the pairs come back in check order, a set of pairs must give one key
        pairKeys.sort();
        var pairsKey = pairKeys.join(" ");
        return self.params.source + " " + self.params.targetSource + " " + pairsKey;
    };

    self.restoreStepScreen = function () {
        var currentIndex = self.myBotEngine.history.currentIndex;
        var reachedScreens = self.stepScreens.filter(function (stepScreen) {
            return stepScreen.engineStepIndex <= currentIndex;
        });
        self.stepScreens = reachedScreens;
        var stepScreen = reachedScreens[reachedScreens.length - 1];
        if (!stepScreen) {
            return;
        }
        var stepDivIds = [
            self.params.validationDivId,
            self.params.nonExactDivId,
            self.params.aiDivId,
            self.params.aiEquivDivId,
            self.params.aiSubclassDivId,
            self.params.aiRemainingDivId,
        ];
        stepDivIds.forEach(function (divId) {
            $("#" + divId).parent().hide();
        });
        // left there, the buttons of another step act on its hidden tree
        $("#" + self.params.generateEquivBtnDivId).empty().hide();
        $("#" + AlignmentWorkflow.aiStepButtonsDivId).empty().hide();
        $("#" + stepScreen.sectionDivId).parent().show();
        if (stepScreen.renderActions) {
            stepScreen.renderActions();
        }
    };

    /**
     * Starts the alignment bot.
     * @param {Object} [workflow] - Optional workflow override.
     * @param {Object} _params - { bulkSimilars, fromWordsMap, source, targetSource, botDivId, validationDivId, nonExactDivId }.
     * @param {function} [callbackFn] - Optional end callback.
     * @returns {void}
     */
    self.start = function (workflow, _params, callbackFn) {
        self.title = "Alignment";
        if (_params && _params.title) {
            self.title = _params.title;
        }
        var startParams = self.myBotEngine.fillStartParams(arguments);

        var isSkosRun = false;
        if (_params) {
            isSkosRun = AlignmentWorkflow.isSkosTarget(_params.targetSource);
        }
        if (!workflow) {
            workflow = self.workflow;
            if (isSkosRun) {
                workflow = self.skosWorkflow;
            }
        }
        // Step titles follow the workflow labels: the AI steps write skos matches instead of OWL triples.
        if (isSkosRun) {
            self.functionTitles.equivalentClassAiFn = "Exact match AI (skos:exactMatch)";
            self.functionTitles.subclassAiFn = "Subclass / inverse subclass (skos:narrower)";
        } else {
            self.functionTitles.equivalentClassAiFn = "Equivalent class (Exact match AI)";
            self.functionTitles.subclassAiFn = "Subclass / inverse subclass";
        }
        self.params = {
            bulkSimilars: {},
            fromWordsMap: {},
            source: null,
            targetSource: null,
            validationDivId: "Alignment_validationDiv",
            generateEquivBtnDivId: "Alignment_generateEquivBtnDiv",
            nonExactDivId: "Alignment_nonExactDiv",
            aiDivId: "Alignment_aiDiv",
            aiEquivDivId: "Alignment_aiEquivDiv",
            aiSubclassDivId: "Alignment_aiSubclassDiv",
            aiRemainingDivId: "Alignment_aiRemainingDiv",
            exact: [],
            splitNonExact: [],
            nonExact: [],
            aiBuckets: null,
            // non-exact pairs the definitions and the AI answer were computed for, so a back then
            // forward over unchanged pairs reuses them instead of fetching and paying the LLM again
            definitionsKey: null,
            aiTreatmentKey: null,
            // AI answer each validation tree was drawn from, so a forward keeps its checkboxes
            aiTreatmentKeyByTreeDivId: {},
        };
        self.stepScreens = [];
        self.pendingStep = null;

        var initOptions = null;
        if (_params && _params.botDivId) {
            initOptions = {divId: _params.botDivId};
        }

        self.myBotEngine.init(Alignment_bot, workflow, initOptions, function () {
            self.myBotEngine.startParams = startParams;
            if (_params) {
                for (var key in _params) {
                    self.params[key] = _params[key];
                }
            }
            AlignmentWorkflow.setRunSources(self.params.targetSource, self.params.alignmentSource);
            self.myBotEngine.nextStep();
        });
    };

    /**
     * Builds the bot workflow. Its two AI steps are named after the triples they write, which differ
     * between the OWL alignment (equivalentClass / subClassOf) and the SKOS one (exact match / narrower),
     * hence the two labels rather than two copies of the workflow.
     * @param {string} exactStepLabel - Bubble label of the step writing the exact alignment triples.
     * @param {string} closeStepLabel - Bubble label of the step writing the subclass / narrower triples.
     * @returns {Object} The workflow object.
     */
    self.buildWorkflow = function (exactStepLabel, closeStepLabel) {
        // labels and superclass are no longer bot steps: they are buttons of the validation steps
        // (AlignmentWorkflow.renderLabelAndSuperClassButtons).
        // "Reindex graph" must stay under _OR: a bare string key is resolved as a function name by the
        // engine, which raised "function not defined".
        var closeStepAlternatives = {};
        closeStepAlternatives[closeStepLabel] = {
            subclassAiFn: {
                _OR: {
                    "Reindex graph": {
                        reindexGraphFn: {
                            _OR: {
                                "Show remaining": {remainingFn: {endFn: {}}},
                                "End": {endFn: {}}
                            }
                        }
                    },
                    "Show remaining": {remainingFn: {endFn: {}}},
                    "End": {endFn: {}}
                }
            }
        };
        var exactStepAlternatives = {};
        exactStepAlternatives[exactStepLabel] = {
            equivalentClassAiFn: {_OR: closeStepAlternatives}
        };
        return {
            startFn: {
                splitFn: {
                    showValidationFn: {
                        _OR: {
                            "view non exact match": {
                                viewNonExactFn: {
                                    showNonExactFn: {
                                        _OR: {
                                            "AI treatment": {
                                                buildDefinitionsFn: {
                                                    aiTreatmentFn: {_OR: exactStepAlternatives},
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        };
    };

    self.workflow = self.buildWorkflow("Generate AI equivalent class", "Generate subclass of and inverse subclass of");
    self.skosWorkflow = self.buildWorkflow("generate skos exact match", "generate skos:narrower");

    self.functionTitles = {
        startFn: "Label alignment",
        splitFn: "Split exact / non-exact (case + plural)",
        showValidationFn: "Validate exact matches (uncheck to exclude)",
        viewNonExactFn: "View non-exact matches",
        showNonExactFn: "Show non-exact matches",
        buildDefinitionsFn: "Build class definitions (for LLM)",
        aiTreatmentFn: "AI treatment (classify non-exacts)",
        equivalentClassAiFn: "Equivalent class (Exact match AI)",
        subclassAiFn: "Subclass / inverse subclass",
        remainingFn: "Remaining (export)",
        reindexGraphFn:"Reindex target Graph",

    };

    self.functions = {
        startFn: function () {
            self.myBotEngine.nextStep();
        },
        endFn: function () {
            // Alignment runs the bot in a plain div (not a jQuery UI dialog), so the engine's closeDialog()
            // throws "cannot call methods on dialog prior to initialization" — harmless, so swallow it.
            try {
                self.myBotEngine.end();
            } catch (e) {
                // no dialog to close in the embedded-div bot
            }
        },
        splitFn: function () {
            var result = AlignmentWorkflow.splitExactMatches(self.params.bulkSimilars, self.params.fromWordsMap);
            self.params.exact = result.exact;
            self.params.splitNonExact = result.nonExact;
            self.myBotEngine.nextStep();
        },
        showValidationFn: function () {
            // Standalone buttons on the checked exact matches (equivalentClass / labels / superclass),
            // decoupled from advancing the bot.
            self.showStepScreen(self.params.validationDivId, function () {
                AlignmentWorkflow.renderValidationStepButtons(self.params.generateEquivBtnDivId, self.params.targetSource, self.params.source);
            });
            var headerInfo = {
                headerDivId: "Alignment_validationHeader",
                sourceName: self.params.source,
                targetName: self.params.targetSource,
            };
            AlignmentWorkflow.renderValidation(self.params.validationDivId, self.params.exact, headerInfo, function () {
                self.myBotEngine.nextStep();
            });
        },
        viewNonExactFn: function () {
            // Only navigation: demote the unchecked exact pairs to non-exacts and move to the non-exact step.
            // equivalentClass creation is now done by the standalone "generate equivalent class" button.
            var split = AlignmentWorkflow.getValidatedSplit(self.params.validationDivId);
            self.params.nonExact = self.params.splitNonExact.concat(split.unchecked);
            self.myBotEngine.nextStep();
        },
        showNonExactFn: function () {
            self.showStepScreen(self.params.nonExactDivId);
            AlignmentWorkflow.renderNonExact(self.params.nonExactDivId, self.params.nonExact);
            self.myBotEngine.nextStep();
        },
        buildDefinitionsFn: function () {
            var nonExactKey = self.getNonExactKey();
            if (self.params.definitionsKey === nonExactKey) {
                return self.myBotEngine.nextStep();
            }
            // Builds AlignmentWorkflow.definitions (source + target class definitions) for the LLM step.
            window.UI.message("fetching the class definitions of " + self.params.nonExact.length + " pairs...", false, true);
            var pendingStep = {};
            self.pendingStep = pendingStep;
            AlignmentWorkflow.buildDefinitions(self.params.source, self.params.targetSource, self.params.nonExact, function (err) {
                if (self.pendingStep !== pendingStep) {
                    return;
                }
                if (err) {
                    window.UI.message("Error fetching definitions: " + AlignmentWorkflow.errorText(err), true);
                    return self.myBotEngine.previousStep();
                }
                self.params.definitionsKey = nonExactKey;
                self.myBotEngine.nextStep();
            });
        },
        aiTreatmentFn: function () {
            var nonExactKey = self.getNonExactKey();
            // its section still holds the rendering of that answer, hidden by the later steps
            if (self.params.aiTreatmentKey === nonExactKey) {
                self.showStepScreen(self.params.aiDivId);
                return self.myBotEngine.nextStep();
            }
            window.UI.message("AI treatment of " + self.params.nonExact.length + " pairs, it may take a few minutes...", false, true);
            var pendingStep = {};
            self.pendingStep = pendingStep;
            // Classifies the non-exacts via the AI route (non-exacts + definitions table), using the
            // model configured in mainConfig.llm.
            var isAbandoned = function () {
                return self.pendingStep !== pendingStep;
            };
            AlignmentWorkflow.runAiTreatment(self.params.source, self.params.targetSource, self.params.nonExact, AlignmentWorkflow.definitions, self.params.aiDivId, isAbandoned, function (err) {
                if (err) {
                    window.UI.message("Error during AI treatment: " + AlignmentWorkflow.errorText(err), true);
                    return self.myBotEngine.previousStep();
                }
                self.params.aiTreatmentKey = nonExactKey;
                self.showStepScreen(self.params.aiDivId);
                window.UI.message("AI treatment done", true);
                self.myBotEngine.nextStep();
            });
        },
        equivalentClassAiFn: function () {
            // Recover URIs for the LLM classifications, split by category, and start the post-AI flow.
            var enriched = AlignmentWorkflow.enrichWithUris(AlignmentWorkflow.aiTreatment.classifications, self.params.nonExact);
            self.params.aiBuckets = AlignmentWorkflow.splitByAiCategory(enriched);
            if (self.params.aiBuckets.exactAi.length === 0) {
                alert("No Exact match AI — moving to the next step.");
                self.myBotEngine.nextStep();
                return;
            }

            var stepTitle = "Exact match AI → equivalentClass";
            var saveLabel = "generate AI equivalent class";
            var exportFileName = "equivalent_class_AI.csv";
            var createdLabel = "equivalent classes";
            var predicateUri = AlignmentWorkflow.owlEquivalentClassUri;
            if (AlignmentWorkflow.isSkosTarget(self.params.targetSource)) {
                stepTitle = "Exact match AI → skos:exactMatch";
                saveLabel = "generate skos exact match";
                exportFileName = "skos_exact_match.csv";
                createdLabel = "skos:exactMatch";
                predicateUri = AlignmentWorkflow.skosExactMatchUri;
            }
            var savePairs = function (pairs, callback) {
                AlignmentWorkflow.generateAlignmentTriplesIdempotent(pairs, predicateUri, callback);
            };

            // The save button creates the triples (does NOT advance); "Exporter" exports; the next bubble
            // advances to the narrower / subclass step (no save required).
            var onSave = function (treeDivId) {
                var split = AlignmentWorkflow.getAiCheckSplit(treeDivId);
                window.UI.message("creating " + createdLabel + " in " + AlignmentWorkflow.ALIGNMENT_SOURCE + "...", false, true);
                savePairs(split.checked, function (err, result) {
                    if (err) {
                        window.UI.message("Error inserting " + createdLabel + ": " + (err.message || err), true);
                        return;
                    }
                    var message = result.created + " " + createdLabel + " created";
                    if (result.skipped > 0) {
                        message += " (" + result.skipped + " already created, skipped)";
                    }
                    window.UI.message(message + " in " + AlignmentWorkflow.ALIGNMENT_SOURCE, true);
                });
            };
            var onExport = function (treeDivId) {
                var split = AlignmentWorkflow.getAiCheckSplit(treeDivId);
                var getExactTriple = function (pair) {
                    return AlignmentWorkflow.getAlignmentTriple(pair, predicateUri);
                };
                AlignmentWorkflow.exportTriplesToCsv(split.checked, getExactTriple, exportFileName);
            };
            self.showStepScreen(self.params.aiEquivDivId, function () {
                AlignmentWorkflow.renderAiStepButtons(self.params.aiEquivDivId, saveLabel, {onSave: onSave, onExport: onExport});
            });
            if (self.params.aiTreatmentKeyByTreeDivId[self.params.aiEquivDivId] !== self.params.aiTreatmentKey) {
                AlignmentWorkflow.renderAiValidationStep(self.params.aiEquivDivId, self.params.aiBuckets.exactAi, {
                    title: stepTitle,
                    sourceName: self.params.source,
                    targetName: self.params.targetSource,
                });
                self.params.aiTreatmentKeyByTreeDivId[self.params.aiEquivDivId] = self.params.aiTreatmentKey;
            }
            // Reveal the advance bubble ("Generate subclass of and inverse subclass of") — no save required.
            self.myBotEngine.nextStep();
        },
        subclassAiFn: function () {
            var subPairs = self.params.aiBuckets.subclassOf.concat(self.params.aiBuckets.subclassOfInverse);
            if (subPairs.length === 0) {
                alert("No SubclassOf / SubclassOf inverse — moving to the next step.");
                self.myBotEngine.nextStep();
                return;
            }

            var stepTitle = "SubclassOf / SubclassOf inverse → subClassOf";
            var saveLabel = "generate subclass of and inverse subclass of";
            var exportFileName = "subclass_AI.csv";
            var createdLabel = "subClassOf triples";
            var savePairs = AlignmentWorkflow.generateSubClassesIdempotent;
            if (AlignmentWorkflow.isSkosTarget(self.params.targetSource)) {
                stepTitle = "SubclassOf / SubclassOf inverse → skos:narrower";
                saveLabel = "generate skos:narrower";
                exportFileName = "skos_narrower.csv";
                createdLabel = "skos:narrower / skos:broader";
                savePairs = AlignmentWorkflow.generateSkosHierarchyTriplesIdempotent;
            }

            var onSave = function (treeDivId) {
                var split = AlignmentWorkflow.getAiCheckSplit(treeDivId);
                window.UI.message("creating " + createdLabel + " in " + AlignmentWorkflow.ALIGNMENT_SOURCE + "...", false, true);
                savePairs(split.checked, function (err, result) {
                    if (err) {
                        window.UI.message("Error inserting " + createdLabel + ": " + (err.message || err), true);
                        return;
                    }
                    var message = result.created + " " + createdLabel + " created";
                    if (result.skipped > 0) {
                        message += " (" + result.skipped + " already created, skipped)";
                    }
                    window.UI.message(message + " in " + AlignmentWorkflow.ALIGNMENT_SOURCE, true);
                });
            };
            var onExport = function (treeDivId) {
                var split = AlignmentWorkflow.getAiCheckSplit(treeDivId);
                AlignmentWorkflow.exportTriplesToCsv(split.checked, AlignmentWorkflow.getHierarchyTriple, exportFileName);
            };
            self.showStepScreen(self.params.aiSubclassDivId, function () {
                AlignmentWorkflow.renderAiStepButtons(self.params.aiSubclassDivId, saveLabel, {onSave: onSave, onExport: onExport});
            });
            if (self.params.aiTreatmentKeyByTreeDivId[self.params.aiSubclassDivId] !== self.params.aiTreatmentKey) {
                AlignmentWorkflow.renderAiValidationStep(self.params.aiSubclassDivId, subPairs, {
                    title: stepTitle,
                    sourceName: self.params.source,
                    targetName: self.params.targetSource,
                });
                self.params.aiTreatmentKeyByTreeDivId[self.params.aiSubclassDivId] = self.params.aiTreatmentKey;
            }
            // Reveal the advance bubble ("Show remaining").
            self.myBotEngine.nextStep();
        },
        remainingFn: function () {
            var buckets = self.params.aiBuckets;
            // the rows unchecked in the two AI validation trees join the remaining ones; a bucket left
            // empty drew no tree in this run, its split would read the one of a previous run
            var uncheckedExactAi = [];
            if (buckets.exactAi.length > 0) {
                uncheckedExactAi = AlignmentWorkflow.getAiCheckSplit(self.params.aiEquivDivId + "_tree").unchecked;
            }
            var uncheckedSubclass = [];
            if (buckets.subclassOf.length + buckets.subclassOfInverse.length > 0) {
                uncheckedSubclass = AlignmentWorkflow.getAiCheckSplit(self.params.aiSubclassDivId + "_tree").unchecked;
            }
            var remaining = uncheckedExactAi.concat(uncheckedSubclass, buckets.notMatch, buckets.unknown, buckets.other);
            if (remaining.length === 0) {
                alert("No remaining rows to export — end of workflow.");
                self.myBotEngine.nextStep();
                return;
            }
            var columns = aiCsvColumns(self.params.source, self.params.targetSource);
            var onExport = function () {
                AlignmentWorkflow.exportPairsToCsv(remaining, columns, "remaining_AI.csv");
                self.myBotEngine.nextStep();
            };
            self.showStepScreen(self.params.aiRemainingDivId, function () {
                AlignmentWorkflow.renderRemaining(self.params.aiRemainingDivId, remaining, self.params.source, self.params.targetSource, onExport);
            });
        },

        // createLabelsFn / createSuperClassFn removed: both wrote into the reference ontology graph
        // (Config.sources[targetSource].graphUri) instead of the alignment source, and swept the whole
        // graph regardless of the checked rows. They are now the "generate label" / "create superclass"
        // buttons of the validation step, in AlignmentWorkflow.renderValidationStepButtons.

        // Reindexes the source that actually received the generated triples (the one chosen in
        // "Save triples in"), not the reference ontology: without it the new equivalentClass,
        // subClassOf and label triples stay invisible to the ElasticSearch-backed searches.
        reindexGraphFn: function () {
            var alignmentSource = AlignmentWorkflow.ALIGNMENT_SOURCE;
            if (!alignmentSource) {
                window.UI.message("no source chosen in Save triples in: nothing to reindex", true);
                return self.myBotEngine.previousStep();
            }
            self.myBotEngine.message("indexing " + alignmentSource + "...");
            window.UI.message("indexing " + alignmentSource + "...", false, true);
            var pendingStep = {};
            self.pendingStep = pendingStep;
            SearchUtil.generateElasticIndex(
                alignmentSource,
                {
                    indexProperties: 1,
                    indexNamedIndividuals: 1,
                },
                function (err, _result) {
                    if (self.pendingStep !== pendingStep) {
                        return;
                    }
                    if (err) {
                        window.UI.message("Error indexing " + alignmentSource + ": " + (err.responseText || err), true);
                        return self.myBotEngine.previousStep();
                    }
                    window.UI.message(alignmentSource + " indexed", true);
                    self.myBotEngine.message(alignmentSource + " indexed")
                    self.myBotEngine.nextStep();
                },
            );

        },

    };

    return self;
})();

export default Alignment_bot;
window.Alignment_bot = Alignment_bot;
