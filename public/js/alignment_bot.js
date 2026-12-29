import BotEngineClass from "/vocables/modules/bots/_botEngineClass.js";
import CommonBotFunctions from "/vocables/modules/bots/_commonBotFunctions.js";
import AlignmentMakeSimilars from "./makeSimilars.js";
import AlignmentWorkflow from "./alignWorkflow.js";

var Alignment_bot = (function () {
    var self = {};
    self.myBotEngine = new BotEngineClass();
    self.title = "Alignment";
    self.validationTreeDivId = "Alignment_validationTree";
    // above the bot panel, which would hide it
    self.validationDialogZIndex = 10000;
    // step whose answer is awaited, dropped by Previous and Reset so a late answer cannot move the bot
    self.pendingStep = null;
    self.reindexingSources = {};

    // !important: the bot engine sets its sizes inline. Loaded in the bot panel, the other bots keep theirs
    self.botPanelStyle = `
        <style>
            #botContainerDiv { width: min(900px, 85vw) !important; height: 75vh; max-height: 75vh !important; display: flex; flex-direction: column; font-size: 16px; }
            #botContainerDiv > div { flex-shrink: 0; }
            #botContainerDiv > #botTA { flex: 1 1 0; min-height: 0; max-height: none !important; font-size: 16px; }
            #botTreeContainer > div:last-child { height: 45vh; max-height: 45vh !important; }
            #botTreeContainer input { width: 300px !important; font-size: 15px !important; }
            #botTreeContainer .jstree-anchor, #botContainerDiv #bot_resourcesProposalSelect { font-size: 16px; }
        </style>`;

    self.start = function () {
        self.cancelPendingStep();
        self.myBotEngine.init(Alignment_bot, self.workflow, null, function () {
            self.params = {
                fromSource: "",
                fromClass: "",
                toSource: "",
                alignmentType: "",
                writeSource: "",
                similarsKey: null,
                exact: [],
                nonExact: [],
                aiTreatmentKey: null,
                aiExact: [],
                subclassOf: [],
                subclassOfInverse: [],
            };
            $("#botContainerDiv").prepend(self.botPanelStyle);
            UI.clampAndCenterDialog("botPanel");
            $("#botPanel").off("dialogclose.alignment");
            $("#botPanel").on("dialogclose.alignment", self.onBotPanelClose);
            self.myBotEngine.nextStep();
        });
    };

    self.onBotPanelClose = function () {
        self.cancelPendingStep();
        if (self.currentValidation) {
            self.leaveValidation();
        }
    };

    // the engine returns to the choice before the last one: from a step running or waiting for a click,
    // that skips the choice which launched it
    self.myBotEngine.previousStep = function () {
        var history = self.myBotEngine.history;
        if (history.step.indexOf(history.currentIndex) < 0) {
            history.step.push(history.currentIndex);
        }
        self.cancelPendingStep();
        // a tree left by the Previous button stays above the list
        $("#botTreeContainer").remove();
        BotEngineClass.prototype.previousStep.call(self.myBotEngine);
    };

    self.subclassOfInverseWorkflow = { _OR: { "SubclassOf inverse": { validateSubclassOfInverseFn: { endFn: {} } }, End: { endFn: {} } } };
    self.subclassOfWorkflow = { _OR: { SubclassOf: { validateSubclassOfFn: { endFn: {} } }, End: { endFn: {} } } };
    self.bothSubclassOfWorkflow = { _OR: { SubclassOf: { validateSubclassOfFn: self.subclassOfInverseWorkflow }, End: { endFn: {} } } };

    // the source written into decides which hierarchy steps are proposed
    self.buildValidationWorkflow = function (hierarchyWorkflow) {
        return {
            listSimilarsFn: {
                validateExactFn: {
                    _OR: {
                        "AI treatment": { aiTreatmentFn: { validateAiExactFn: hierarchyWorkflow } },
                        End: { endFn: {} },
                    },
                },
            },
        };
    };

    self.toSourceWorkflow = {
        toSourceFn: {
            alignmentTypeFn: {
                writeSourceFn: {
                    _OR: {
                        "From source": { writeInFromSourceFn: self.buildValidationWorkflow(self.subclassOfWorkflow) },
                        "To source": { writeInToSourceFn: self.buildValidationWorkflow(self.subclassOfInverseWorkflow) },
                        "Third source": { thirdSourceFn: self.buildValidationWorkflow(self.bothSubclassOfWorkflow) },
                        "New third source": { newThirdSourceFn: self.buildValidationWorkflow(self.bothSubclassOfWorkflow) },
                    },
                },
            },
        },
    };

    self.workflow = {
        fromSourceFn: {
            fromClassesFn: {
                _OR: {
                    "All classes": { allClassesFn: self.toSourceWorkflow },
                    "One class and its subclasses": { oneClassFn: self.toSourceWorkflow },
                },
            },
        },
    };

    self.functionTitles = {
        fromSourceFn: "Select the From source: the source whose classes will be aligned",
        fromClassesFn: "Choose which classes of the From source to align",
        allClassesFn: "All the classes of the From source will be aligned",
        oneClassFn: "Select the class to align, its subclasses will be aligned too",
        toSourceFn: "Select the To source: the source in which similar classes will be searched",
        alignmentTypeFn: "Choose the type of links to create: OWL (equivalentClass, subClassOf) or SKOS (exactMatch, broader)",
        writeSourceFn: "Choose the source in which the links will be written",
        writeInFromSourceFn: "The links will be written in the From source",
        writeInToSourceFn: "The links will be written in the To source",
        thirdSourceFn: "Select the existing source in which the links will be written",
        newThirdSourceFn: "Enter the name of the new source in which the links will be written, then press Enter",
        listSimilarsFn: "Searching the To source for classes with similar labels...",
        validateExactFn: "Validate the exact matches: same label, ignoring case and plural",
        aiTreatmentFn: "The AI is classifying the pairs that are not exact matches...",
        validateAiExactFn: "Validate the exact matches found by the AI",
        validateSubclassOfFn: "Validate the From classes that are subclasses of a To class",
        validateSubclassOfInverseFn: "Validate the To classes that are subclasses of a From class",
        endFn: "End of the alignment",
    };

    // asked once the validation is closed, about the choice that follows it
    self.nextChoiceTitles = {
        exact: "Choose AI treatment to classify the pairs that are not exact matches, or End to stop here",
        aiExact: "Choose the subclass links found by the AI to validate them, or End to stop here",
        subclassOf: "Choose SubclassOf inverse to validate the links in the other direction, or End to stop here",
    };

    self.functions = {
        fromSourceFn: function () {
            self.showSourcesTree("fromSource", Object.keys(Config.sources));
        },
        fromClassesFn: function () {
            self.myBotEngine.showList(["All classes", "One class and its subclasses"]);
        },
        allClassesFn: function () {
            self.params.fromClass = "";
            self.myBotEngine.nextStep();
        },
        oneClassFn: function () {
            var pendingStep = self.startPendingStep();
            var classes = [];
            CommonBotFunctions.listVocabClasses(self.params.fromSource, false, classes, function (err) {
                if (self.pendingStep !== pendingStep) {
                    return;
                }
                self.pendingStep = null;
                UI.message("", true);
                if (err) {
                    return self.stopOnError(err);
                }
                self.showClassesTree(classes);
            });
        },
        toSourceFn: function () {
            var sourceLabels = Object.keys(Config.sources);
            var otherSourceLabels = sourceLabels.filter(function (sourceLabel) {
                return sourceLabel !== self.params.fromSource;
            });
            self.showSourcesTree("toSource", otherSourceLabels);
        },
        alignmentTypeFn: function () {
            self.myBotEngine.showList(["OWL", "SKOS"], "alignmentType");
        },
        writeSourceFn: function () {
            var choices = [];
            var readOnlySources = [];
            if (Lineage_sources.isSourceEditableForUser(self.params.fromSource)) {
                choices.push("From source");
            } else {
                readOnlySources.push(self.params.fromSource);
            }
            if (Lineage_sources.isSourceEditableForUser(self.params.toSource)) {
                choices.push("To source");
            } else {
                readOnlySources.push(self.params.toSource);
            }
            choices.push("Third source", "New third source");
            if (readOnlySources.length > 0) {
                UI.message("read only: " + readOnlySources.join(", "), true);
            }
            self.myBotEngine.showList(choices);
        },
        writeInFromSourceFn: function () {
            self.params.writeSource = self.params.fromSource;
            self.myBotEngine.nextStep();
        },
        writeInToSourceFn: function () {
            self.params.writeSource = self.params.toSource;
            self.myBotEngine.nextStep();
        },
        thirdSourceFn: function () {
            var sourceLabels = Object.keys(Config.sources);
            var thirdSourceLabels = sourceLabels.filter(function (sourceLabel) {
                var isAlignedSource = sourceLabel === self.params.fromSource || sourceLabel === self.params.toSource;
                return !isAlignedSource && Lineage_sources.isSourceEditableForUser(sourceLabel);
            });
            self.showSourcesTree("writeSource", thirdSourceLabels);
        },
        newThirdSourceFn: function () {
            self.myBotEngine.promptValue("source label", "writeSource", "", null, function () {
                self.createThirdSource(self.params.writeSource);
            });
        },
        listSimilarsFn: function () {
            var similarsKey = [self.params.fromSource, self.params.fromClass, self.params.toSource].join(AlignmentWorkflow.nodeIdSeparator);
            // the unchecked pairs stay unchecked when the user comes back
            if (self.params.similarsKey === similarsKey) {
                return self.myBotEngine.nextStep();
            }
            var pendingStep = self.startPendingStep();
            var isAbandoned = function () {
                return self.pendingStep !== pendingStep;
            };
            AlignmentMakeSimilars.listSimilars(self.params, isAbandoned, function (err, result) {
                if (isAbandoned()) {
                    return;
                }
                if (err) {
                    return self.stopOnError(err);
                }
                self.pendingStep = null;
                var matches = AlignmentWorkflow.splitExactMatches(result.bulkSimilars, result.fromWordsMap);
                self.params.exact = matches.exact;
                self.params.nonExact = matches.nonExact;
                self.params.similarsKey = similarsKey;
                self.myBotEngine.nextStep();
            });
        },
        validateExactFn: function () {
            self.openValidationDialog("exact");
        },
        aiTreatmentFn: function () {
            self.runAiTreatment();
        },
        validateAiExactFn: function () {
            self.openValidationDialog("aiExact");
        },
        validateSubclassOfFn: function () {
            self.openValidationDialog("subclassOf");
        },
        validateSubclassOfInverseFn: function () {
            self.openValidationDialog("subclassOfInverse");
        },
        endFn: function () {
            self.myBotEngine.end();
        },
    };

    self.startPendingStep = function () {
        // the engine leaves the last list clickable, a second click would move the bot twice
        $("#bot_resourcesProposalSelect").hide();
        self.pendingStep = {};
        return self.pendingStep;
    };

    self.cancelPendingStep = function () {
        if (self.pendingStep) {
            UI.message("", true);
        }
        self.pendingStep = null;
    };

    self.stopOnError = function (err) {
        UI.message("", true);
        MainController.errorAlert(err);
        self.myBotEngine.previousStep();
    };

    self.showSourcesTree = function (varToFill, sourceLabels) {
        // undefined when the profile allows no schema
        var treeNodes = SourceSelectorWidget.getSourcesJstreeData(["OWL"], sourceLabels) || [];
        var folders = treeNodes.filter(function (node) {
            return node.type === "Folder";
        });
        var folderIds = folders.map(function (folder) {
            return folder.id;
        });
        self.myBotEngine.showTree(treeNodes, varToFill, { parentNodeIds: folderIds });
    };

    self.showClassesTree = function (classes) {
        var fromSource = self.params.fromSource;
        if (OntologyModels.isAboveMaxClasses(fromSource)) {
            return CommonBotFunctions.showVocabClassesList(self.myBotEngine, fromSource, classes, "fromClass");
        }
        var classesById = Config.ontologiesVocabularyModels[fromSource].classes;
        var treeNodes = classes.map(function (fromClass) {
            var parentClass = "#";
            var classModel = classesById[fromClass.id];
            if (classModel && classesById[classModel.superClass] && classModel.superClass !== fromClass.id) {
                parentClass = classModel.superClass;
            }
            return { id: fromClass.id, text: CommonBotFunctions.escapeHtml(fromClass.label), parent: parentClass, type: "Class" };
        });
        self.myBotEngine.showTree(treeNodes, "fromClass", { openAll: false });
    };

    self.createThirdSource = function (sourceLabel) {
        var sourceNameError = Lineage_createSLSVsource.validateSourceName(sourceLabel);
        if (sourceNameError) {
            self.myBotEngine.insertBotMessage(sourceNameError, { isError: true });
            return self.functions.newThirdSourceFn();
        }
        var graphUri = Config.sousLeSensVocablesGraphUri + sourceLabel + "/";
        var pendingStep = self.startPendingStep();
        UI.message("creating " + sourceLabel + "...", false, true);
        async.series(
            [
                function (callbackSeries) {
                    Lineage_createSLSVsource.createSource(sourceLabel, graphUri, [], callbackSeries);
                },
                function (callbackSeries) {
                    MainController.loadSources(null, callbackSeries);
                },
            ],
            function (err) {
                UI.message("", true);
                if (!err) {
                    MainController.initControllers();
                }
                if (self.pendingStep !== pendingStep) {
                    return;
                }
                self.pendingStep = null;
                // createSource already showed its error
                if (err) {
                    return self.myBotEngine.previousStep();
                }
                self.myBotEngine.nextStep();
            },
        );
    };

    self.runAiTreatment = function () {
        var uncheckedExactPairs = self.params.exact.filter(function (pair) {
            return pair.isChecked === false;
        });
        var nonExactPairs = self.params.nonExact.concat(uncheckedExactPairs);
        if (nonExactPairs.length === 0) {
            self.params.aiTreatmentKey = null;
            self.setAiPairs([]);
            self.myBotEngine.insertBotMessage("no non exact pair");
            return self.myBotEngine.nextStep();
        }
        var pairKeys = nonExactPairs.map(function (pair) {
            return pair.srcUri + AlignmentWorkflow.nodeIdSeparator + pair.tgtUri;
        });
        var aiTreatmentKey = pairKeys.join(" ");
        // same pairs as the last answer: the LLM is not paid twice
        if (self.params.aiTreatmentKey === aiTreatmentKey) {
            return self.myBotEngine.nextStep();
        }
        var pendingStep = self.startPendingStep();
        var definitions = null;
        var aiResponse = null;
        UI.message("AI treatment of " + nonExactPairs.length + " pairs, it may take a few minutes...", false, true);
        async.series(
            [
                function (callbackSeries) {
                    AlignmentWorkflow.buildDefinitions(self.params.fromSource, self.params.toSource, nonExactPairs, function (err, result) {
                        definitions = result;
                        callbackSeries(err);
                    });
                },
                function (callbackSeries) {
                    // Previous was clicked during the definitions: the LLM is not called for nothing
                    if (self.pendingStep !== pendingStep) {
                        return;
                    }
                    AlignmentWorkflow.runAiTreatment(nonExactPairs, definitions, function (err, result) {
                        aiResponse = result;
                        callbackSeries(err);
                    });
                },
            ],
            function (err) {
                if (self.pendingStep !== pendingStep) {
                    return;
                }
                self.pendingStep = null;
                if (err) {
                    return self.stopOnError(err);
                }
                self.params.aiTreatmentKey = aiTreatmentKey;
                if (aiResponse.parseError) {
                    // an incomplete answer is asked again when the user comes back
                    self.params.aiTreatmentKey = null;
                    MainController.errorAlert("Some pairs were not classified: " + aiResponse.parseError);
                }
                var classifiedPairs = AlignmentWorkflow.enrichWithUris(aiResponse.classifications, nonExactPairs);
                self.setAiPairs(classifiedPairs);
                self.myBotEngine.nextStep();
            },
        );
    };

    self.setAiPairs = function (classifiedPairs) {
        // a label the LLM rewrote is found in no pair, so it has no URI
        var pairsWithUris = classifiedPairs.filter(function (pair) {
            return pair.srcUri;
        });
        var buckets = AlignmentWorkflow.splitByAiCategory(pairsWithUris);
        self.params.aiExact = buckets.exactAi;
        self.params.subclassOf = buckets.subclassOf;
        self.params.subclassOfInverse = buckets.subclassOfInverse;
        var message = "Exact match AI: " + buckets.exactAi.length;
        message += ", SubclassOf: " + buckets.subclassOf.length;
        message += ", SubclassOf inverse: " + buckets.subclassOfInverse.length;
        message += ", Not match: " + buckets.notMatch.length;
        message += ", Unknown: " + (buckets.unknown.length + buckets.other.length + classifiedPairs.length - pairsWithUris.length);
        UI.message(message, true);
    };

    self.getPairRowHtml = function (cells) {
        var cellWidths = [22, 22, 36];
        var cellStyle = "display:inline-block;padding-right:10px;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom";
        var rowHtml = "";
        cells.forEach(function (cell, cellIndex) {
            var cellHtml = CommonBotFunctions.escapeHtml(cell);
            rowHtml += "<span style='" + cellStyle + ";width:" + cellWidths[cellIndex] + "vw' title='" + cellHtml + "'>" + cellHtml + "</span>";
        });
        return rowHtml;
    };

    // the bot waits while the dialog is open and goes on when it closes
    self.openValidationDialog = function (validationName) {
        var pairs = self.params[validationName];
        var validation = AlignmentWorkflow.validations[validationName];
        if (pairs.length === 0) {
            self.myBotEngine.insertBotMessage("no pair");
            // the last step closes the bot at once, with its message
            UI.message(validation.title + ": no pair", true);
            return self.askNextChoice(validationName);
        }
        // Previous comes back to this step and opens its dialog again
        self.myBotEngine.history.step.push(self.myBotEngine.history.currentIndex);
        self.currentValidation = { name: validationName, pairs: pairs, writtenPairs: [], isReindexNeeded: false };

        var property = AlignmentWorkflow.getProperty(validationName, self.params);
        var statement = "From class " + property + " To class";
        if (AlignmentWorkflow.isToClassSubject(validationName, self.params)) {
            statement = "To class " + property + " From class";
        }
        var headerCells = [self.params.fromSource, self.params.toSource];
        if (validationName !== "exact") {
            headerCells.push("AI reason");
        }
        var dialogHtml = `
            <div style="padding: 4px 10px 10px 10px; font-size: 16px">
                <div style="margin-bottom: 6px">Uncheck the wrong pairs, click Write to create the links, then close this window to continue.</div>
                <div style="font-weight: bold; margin-bottom: 10px">Link to create: ${statement}</div>
                <div style="font-weight: bold; border-bottom: 1px solid #ccc; padding: 2px 0 2px 75px">${self.getPairRowHtml(headerCells)}</div>
                <div style="height: 50vh; overflow: auto"><div id="${self.validationTreeDivId}"></div></div>
                <div id="Alignment_validationButtons" style="display: flex; gap: 8px; margin-top: 14px">
                    <button class="slsv-button-1" onclick="Alignment_bot.writeCheckedPairs()">Write</button>
                    <button class="slsv-button-2" onclick="Alignment_bot.exportCsv()">Export CSV</button>
                    <button class="slsv-button-2" onclick="Alignment_bot.exportTriples()">Export triples</button>
                    <button class="w3-button slsv-invisible-button previousIcon" style="margin-left: auto" title="Previous" onclick="Alignment_bot.previousFromValidation()"></button>
                </div>
            </div>`;
        $("#mainDialogDiv").html(dialogHtml);
        var treeNodes = pairs.map(function (pair, pairIndex) {
            var cells = [pair.srcLabel, pair.tgtLabel, pair.reason || ""];
            return { id: self.getPairNodeId(pairIndex), parent: "#", type: "Class", text: self.getPairRowHtml(cells), state: { checked: pair.isChecked !== false } };
        });
        JstreeWidget.loadJsTree(self.validationTreeDivId, treeNodes, { withCheckboxes: true, noScroll: true }, function () {
            UI.clampAndCenterDialog("mainDialogDiv");
        });
        $("#bot_resourcesProposalSelect").hide();
        // under the dialog, which has its own Previous button
        $("#BotUpperButtons").hide();
        UI.openDialog("mainDialogDiv", { title: validation.title, zIndex: self.validationDialogZIndex });
        $("#mainDialogDiv").off(".alignment");
        $("#mainDialogDiv").on("dialogclose.alignment", self.onValidationClose);
    };

    self.getPairNodeId = function (pairIndex) {
        return "Alignment_pair_" + pairIndex;
    };

    self.readCheckedPairs = function () {
        var checkedNodeIds = $("#" + self.validationTreeDivId)
            .jstree(true)
            .get_checked();
        self.currentValidation.pairs.forEach(function (pair, pairIndex) {
            pair.isChecked = checkedNodeIds.indexOf(self.getPairNodeId(pairIndex)) > -1;
        });
        var checkedPairs = self.currentValidation.pairs.filter(function (pair) {
            return pair.isChecked;
        });
        return checkedPairs;
    };

    self.endValidation = function () {
        self.readCheckedPairs();
        var validation = self.currentValidation;
        self.currentValidation = null;
        $("#mainDialogDiv").off(".alignment");
        $("#BotUpperButtons").show();
        if (validation.isReindexNeeded) {
            self.reindexSource(self.params.writeSource);
        }
        return validation;
    };

    self.onValidationClose = function () {
        var validation = self.endValidation();
        self.myBotEngine.insertBotMessage(validation.writtenPairs.length + " / " + validation.pairs.length + " written");
        self.askNextChoice(validation.name);
    };

    self.askNextChoice = function (validationName) {
        self.myBotEngine.insertBotMessage(self.nextChoiceTitles[validationName], { isQuestion: true });
        self.myBotEngine.nextStep();
    };

    // closes the dialog without moving the bot
    self.leaveValidation = function () {
        self.endValidation();
        $("#mainDialogDiv").dialog("close");
    };

    self.previousFromValidation = function () {
        self.leaveValidation();
        self.myBotEngine.previousStep();
    };

    // runs in the background, the bot goes on meanwhile
    self.reindexSource = function (source) {
        // each run recreates the index: two at once on a source would mix their data
        if (self.reindexingSources[source]) {
            self.reindexingSources[source].isNeededAgain = true;
            return;
        }
        var reindexing = { isNeededAgain: false };
        self.reindexingSources[source] = reindexing;
        UI.message("indexing " + source + "...");
        SearchUtil.generateElasticIndex(source, { indexProperties: 1, indexNamedIndividuals: 1 }, function (err) {
            delete self.reindexingSources[source];
            if (err) {
                UI.message("", true);
                MainController.errorAlert(err);
            } else {
                UI.message(source + " indexed", true);
            }
            if (reindexing.isNeededAgain) {
                self.reindexSource(source);
            }
        });
    };

    self.writeCheckedPairs = function () {
        var validation = self.currentValidation;
        // a Reset during the write replaces self.params
        var alignment = self.params;
        var writeSource = alignment.writeSource;
        var checkedPairs = self.readCheckedPairs();
        if (checkedPairs.length === 0) {
            return UI.message("no pair checked", true);
        }
        var triples = AlignmentWorkflow.getTriples(checkedPairs, validation.name, alignment);
        $("#Alignment_validationButtons button").prop("disabled", true);
        // closing moves the bot, which must know what was written
        $("#mainDialogDiv").on("dialogbeforeclose.alignment", function () {
            return false;
        });
        UI.message("writing in " + writeSource + "...", false, true);
        AlignmentWorkflow.writeTriples(triples, writeSource, function (err, createdTriples) {
            $("#Alignment_validationButtons button").prop("disabled", false);
            $("#mainDialogDiv").off("dialogbeforeclose.alignment");
            // a failed write can have inserted its first batches
            var isSourceChanged = Boolean(err) || createdTriples.length > 0;
            if (isSourceChanged && AlignmentWorkflow.isReindexNeeded(validation.name, alignment)) {
                validation.isReindexNeeded = true;
            }
            if (err) {
                UI.message("", true);
                MainController.errorAlert(err);
            } else {
                var newlyWrittenPairs = checkedPairs.filter(function (pair) {
                    return validation.writtenPairs.indexOf(pair) < 0;
                });
                validation.writtenPairs = validation.writtenPairs.concat(newlyWrittenPairs);
                var message = "already written in " + writeSource;
                if (createdTriples.length > 0) {
                    message = AlignmentWorkflow.getCreatedTriplesMessage(createdTriples) + " created in " + writeSource;
                }
                UI.message(message, true);
            }
            // the bot was closed during the write
            if (self.currentValidation !== validation && validation.isReindexNeeded) {
                self.reindexSource(writeSource);
            }
        });
    };

    self.exportCsv = function () {
        self.readCheckedPairs();
        var validation = AlignmentWorkflow.validations[self.currentValidation.name];
        var property = AlignmentWorkflow.getProperty(self.currentValidation.name, self.params);
        var rows = [[self.params.fromSource, self.params.toSource, "category", "reason", "property", "checked"]];
        self.currentValidation.pairs.forEach(function (pair) {
            rows.push([pair.srcLabel, pair.tgtLabel, validation.title, pair.reason, property, pair.isChecked]);
        });
        Export.exportDataToCSV(rows, validation.title + ".csv");
    };

    self.exportTriples = function () {
        var triples = AlignmentWorkflow.getTriples(self.currentValidation.pairs, self.currentValidation.name, self.params);
        var validation = AlignmentWorkflow.validations[self.currentValidation.name];
        Export.downloadStringAsFile(AlignmentWorkflow.toNTriples(triples), validation.title + ".nt", "application/n-triples");
    };

    return self;
})();

export default Alignment_bot;
window.Alignment_bot = Alignment_bot;
