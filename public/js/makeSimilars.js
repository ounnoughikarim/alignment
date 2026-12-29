import AlignmentWorkflow from "./alignWorkflow.js";
import AlignmentUtil from "./alignmentUtil.js"

var AlignmentMakeSimilars = (function () {

    var self = {}
    // Orphans tab, dialog actions: predicate for "create equivalent class" and target source for "create uri".
    var OWL_EQUIVALENT_CLASS = "http://www.w3.org/2002/07/owl#equivalentClass";
    var ALIGNMENT_TSF_SOURCE = "ALIGNMENT_TSF";
    self.searchedLabelsBatchSize = 100;
    // "Class", "owl:class" and "owl:Class|owl:NamedIndividual", depending on the age of the index
    self.classTypeRegex = /(^|:)class(\||$)/i;

    /**
     * Reads the labels of the From classes: the whole source, or one class and its subclasses.
     * @param {string} fromSource - The From source.
     * @param {string} fromClass - URI of the class to align, empty for all the classes.
     * @param {function} callback - callback(err, fromWordsMap), fromWordsMap being { label: [classUri] }.
     * @returns {void}
     */
    self.getFromWordsMap = function (fromSource, fromClass, callback) {
        var subClassesPattern = "";
        if (fromClass) {
            subClassesPattern = "?child1 rdfs:subClassOf{0,5} ?subject. " + Sparql_common.setFilter("subject", [fromClass]);
        }
        var query = "PREFIX owl: <http://www.w3.org/2002/07/owl#> ";
        query += "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> ";
        query += "PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> ";
        query += "SELECT DISTINCT ?child1 ?child1Label " + Sparql_common.getFromStr(fromSource, false, true);
        query += " WHERE { ?child1 rdfs:label ?child1Label. ?child1 rdf:type owl:Class. " + subClassesPattern + " }";
        AlignmentUtil.execSparql(fromSource, query, function (err, result) {
            if (err) {
                return callback(err);
            }
            var fromWordsMap = {};
            result.results.bindings.forEach(function (binding) {
                var label = binding.child1Label.value;
                if (!fromWordsMap[label]) {
                    fromWordsMap[label] = [];
                }
                fromWordsMap[label].push(binding.child1.value);
            });
            callback(null, fromWordsMap);
        });
    };

    /**
     * Searches each word in the index of the To source.
     * @param {string} toSource - The To source.
     * @param {Array<string>} searchedWords - Labels to search.
     * @param {string} wordsKind - What the words are, for the progress message.
     * @param {function} isAbandoned - Tells between two batches that nobody waits for the answer anymore.
     * @param {function} callback - callback(err, { similars, orphans }): the To classes whose label is not longer
     * than the word, and the words without similar.
     * @returns {void}
     */
    self.searchSimilars = function (toSource, searchedWords, wordsKind, isAbandoned, callback) {
        var similars = {};
        var orphans = [];
        var wordBatches = common.array.slice(searchedWords, self.searchedLabelsBatchSize);
        async.eachOfSeries(
            wordBatches,
            function (wordBatch, batchIndex, callbackEach) {
                if (isAbandoned()) {
                    return callbackEach("abandoned");
                }
                UI.message("matching " + searchedWords.length + " " + wordsKind + " in " + toSource + ": " + (batchIndex + 1) + "/" + wordBatches.length, false, true);
                SearchUtil.getElasticSearchMatches(wordBatch, [toSource.toLowerCase()], "match_phrase", 0, 10000, {}, function (err, result) {
                    if (err) {
                        return callbackEach(err);
                    }
                    result.forEach(function (searchResponse, wordIndex) {
                        if (searchResponse.error) {
                            return;
                        }
                        var word = wordBatch[wordIndex];
                        var wordTokensCount = word.split(" ").length;
                        // the index also holds the properties and the individuals of the source
                        var classHits = searchResponse.hits.hits.filter(function (hit) {
                            return !hit._source.type || self.classTypeRegex.test(hit._source.type);
                        });
                        var similarHits = classHits.filter(function (hit) {
                            return hit._source.label.split(" ").length <= wordTokensCount;
                        });
                        similarHits.forEach(function (hit) {
                            if (!similars[word]) {
                                similars[word] = {};
                            }
                            similars[word][hit._source.id] = { label: hit._source.label, score: hit._score };
                        });
                        if (!similars[word]) {
                            orphans.push(word);
                        }
                    });
                    callbackEach();
                });
            },
            function (err) {
                callback(err, { similars: similars, orphans: orphans });
            },
        );
    };

    /**
     * Lists, for each From class, the To classes with a similar label.
     * A label without similar is searched again without its first word.
     * @param {Object} alignment - { fromSource, fromClass, toSource }.
     * @param {function} isAbandoned - See searchSimilars.
     * @param {function} callback - callback(err, { bulkSimilars, fromWordsMap }).
     * @returns {void}
     */
    self.listSimilars = function (alignment, isAbandoned, callback) {
        var fromWordsMap = {};
        var bulkSimilars = {};
        var orphansByShortenedLabel = {};
        async.series(
            [
                function (callbackSeries) {
                    UI.message("reading " + alignment.fromSource + " classes...", false, true);
                    self.getFromWordsMap(alignment.fromSource, alignment.fromClass, function (err, result) {
                        fromWordsMap = result;
                        callbackSeries(err);
                    });
                },
                function (callbackSeries) {
                    self.searchSimilars(alignment.toSource, Object.keys(fromWordsMap), "labels", isAbandoned, function (err, result) {
                        bulkSimilars = result.similars;
                        result.orphans.forEach(function (orphan) {
                            var labelTokens = orphan.split(" ");
                            labelTokens.shift();
                            var remainingLabel = labelTokens.join(" ");
                            var shortenedLabel = remainingLabel.trim();
                            if (!shortenedLabel) {
                                return;
                            }
                            if (!orphansByShortenedLabel[shortenedLabel]) {
                                orphansByShortenedLabel[shortenedLabel] = [];
                            }
                            orphansByShortenedLabel[shortenedLabel].push(orphan);
                        });
                        callbackSeries(err);
                    });
                },
                function (callbackSeries) {
                    self.searchSimilars(alignment.toSource, Object.keys(orphansByShortenedLabel), "shortened labels", isAbandoned, function (err, result) {
                        for (var shortenedLabel in result.similars) {
                            orphansByShortenedLabel[shortenedLabel].forEach(function (orphan) {
                                bulkSimilars[orphan] = result.similars[shortenedLabel];
                            });
                        }
                        callbackSeries(err);
                    });
                },
            ],
            function (err) {
                if (err) {
                    return callback(err);
                }
                var matchedLabelCount = Object.keys(bulkSimilars).length;
                var fromLabelCount = Object.keys(fromWordsMap).length;
                UI.message(matchedLabelCount + " of " + fromLabelCount + " labels of " + alignment.fromSource + " have similars in " + alignment.toSource, true);
                callback(null, { bulkSimilars: bulkSimilars, fromWordsMap: fromWordsMap });
            },
        );
    };

    // HTML-escaping for label text injected into jstree node markup.
    var htmlAmpRegex = /&/g;
    var htmlLtRegex = /</g;
    var htmlGtRegex = />/g;

    /**
     * Escapes a string for safe insertion into jstree node HTML.
     * @param {*} value - The raw value.
     * @returns {string} The escaped string.
     */
    function escapeHtmlText(value) {
        var safe = String(value == null ? "" : value);
        safe = safe.replace(htmlAmpRegex, "&amp;");
        safe = safe.replace(htmlLtRegex, "&lt;");
        safe = safe.replace(htmlGtRegex, "&gt;");
        return safe;
    }

    /**
     * Builds an orphan node's 2-column HTML: [orphan label] | [narrowers]. When a narrower is chosen,
     * the orphan label is prefixed with a check mark and the chosen narrower is shown in bold.
     * @param {string} orphanLabel - The orphan label.
     * @param {Object} orphanNarrowers - Map { narrowerUri: { label, score } } or null.
     * @param {string} chosenNarrowerUri - The selected narrower URI (or null when none).
     * @returns {string} The node HTML (two aligned columns).
     */
    function buildOrphanNodeText(orphanLabel, orphanNarrowers, chosenNarrowerUri) {
        var labelPrefix = "";
        if (chosenNarrowerUri) {
            labelPrefix = "✓ ";
        }
        var col1 = "<span style='display:inline-block;min-width:250px'>" + labelPrefix + escapeHtmlText(orphanLabel) + "</span>";
        var narrowerUris = [];
        if (orphanNarrowers) {
            narrowerUris = Object.keys(orphanNarrowers);
        }
        var parts = [];
        narrowerUris.forEach(function (narrowerUri) {
            var narrowerLabelHtml = escapeHtmlText(orphanNarrowers[narrowerUri].label);
            if (narrowerUri === chosenNarrowerUri) {
                narrowerLabelHtml = "<b>" + narrowerLabelHtml + "</b>";
            }
            parts.push(narrowerLabelHtml);
        });
        var col2 = "<span style='color:#555'>" + parts.join(", ") + "</span>";
        return col1 + col2;
    }

    /**
     * Collects, for each orphan, its narrowers from BOTH its full-label search and its reduced-form
     * search (first word removed). Long labels rarely match narrowers directly, so the meaningful
     * narrowers come from the reduced word (searched in the 2nd pass).
     * @param {Array<string>} orphans - Orphan source labels (first pass).
     * @param {Object} narrowers - Map { searchedWord: { narrowerUri: { label, score } } }.
     * @returns {Object} Map { orphanLabel: { narrowerUri: { label, score } } }.
     */
    function buildOrphanNarrowersMap(orphans, narrowers) {
        var orphanNarrowersMap = {};
        (orphans || []).forEach(function (orphanLabel) {
            var merged = {};
            if (narrowers && narrowers[orphanLabel]) {
                var directUris = Object.keys(narrowers[orphanLabel]);
                directUris.forEach(function (narrowerUri) {
                    merged[narrowerUri] = narrowers[orphanLabel][narrowerUri];
                });
            }
            var tokens = orphanLabel.split(" ");
            if (tokens.length > 1) {
                var reducedTokens = tokens.slice(1);
                var reducedJoined = reducedTokens.join(" ");
                var reducedWord = reducedJoined.trim();
                if (narrowers && narrowers[reducedWord]) {
                    var reducedUris = Object.keys(narrowers[reducedWord]);
                    reducedUris.forEach(function (narrowerUri) {
                        merged[narrowerUri] = narrowers[reducedWord][narrowerUri];
                    });
                }
            }
            orphanNarrowersMap[orphanLabel] = merged;
        });
        return orphanNarrowersMap;
    }

    /**
     * Renders the orphan source terms (those with no similar found) as a flat, all-checked
     * checkbox jsTree in the Orphans tab, with a second column listing each orphan's narrowers.
     * @function
     * @name renderOrphans
     * @memberof module:AlignmentMakeSimilars
     * @param {Array<string>} orphans - Orphan source labels.
     * @param {Object} fromWordsMap - Map { sourceLabel: sourceUri } (used for the node id/URI when available).
     * @param {Object} narrowers - Map { sourceLabel: { narrowerUri: { label, score } } }.
     * @returns {void}
     */
    self.renderOrphans = function (orphans, fromWordsMap, narrowers) {
        var divId = "Alignment_orphansDiv";
        self._orphanSelections = {};
        self._orphansTreeDivId = divId + "_tree";
        var distinctOrphans = [];
        var seenOrphan = {};
        (orphans || []).forEach(function (orphanLabel) {
            if (!seenOrphan[orphanLabel]) {
                seenOrphan[orphanLabel] = 1;
                distinctOrphans.push(orphanLabel);
            }
        });
        AlignmentWorkflow.setResultCount(divId, distinctOrphans.length);
        if (distinctOrphans.length === 0) {
            $("#" + divId).html("<i>no orphans</i>");
            return;
        }
        // Action buttons at the top + header line + a dedicated sub-div for the tree.
        // Only the tree scrolls, so the buttons and the column header stay visible.
        var headerHtml = "<div style='margin-bottom:8px;flex:0 0 auto;'>";
        headerHtml += "<button id='" + divId + "_createEquivalentClass' style='margin-right:8px;'>create equivalent class</button>";
        headerHtml += "<button id='" + divId + "_createUri'>create uri</button>";
        headerHtml += "</div>";
        headerHtml += "<div style='font-weight:bold;border-bottom:1px solid #999;padding:2px 0 2px 40px;flex:0 0 auto;'>";
        headerHtml += "<span style='display:inline-block;min-width:250px'>orphan</span>";
        headerHtml += "<span>narrowers (more specific targets)</span></div>";
        headerHtml += "<div id='" + self._orphansTreeDivId + "' style='flex:1 1 auto;min-height:0;overflow:auto;'></div>";
        $("#" + divId).html(headerHtml);

        var jstreeData = distinctOrphans.map(function (orphanLabel) {
            var orphanUri = null;
            if (fromWordsMap && fromWordsMap[orphanLabel]) {
                orphanUri = fromWordsMap[orphanLabel];
            }
            var orphanNarrowers = null;
            if (narrowers && narrowers[orphanLabel]) {
                orphanNarrowers = narrowers[orphanLabel];
            }
            return {
                id: orphanUri || orphanLabel,
                parent: "#",
                text: buildOrphanNodeText(orphanLabel, orphanNarrowers, null),
                data: { label: orphanLabel, uri: orphanUri, narrowers: orphanNarrowers },
            };
        });
        // NOT checkable: a plain single-selectable jstree (like the Target source list). Clicking an
        // orphan that has narrowers opens the narrowers dialog; choosing a narrower marks the row with a check.
        var options = {
            selectTreeNodeFn: function (event, obj) {
                self.onOrphanSelected(obj);
            },
        };
        JstreeWidget.loadJsTree(self._orphansTreeDivId, jstreeData, options);

        $("#" + divId + "_createEquivalentClass")
            .off("click")
            .on("click", function () {
                self.createEquivalentClassTriples();
            });
        $("#" + divId + "_createUri")
            .off("click")
            .on("click", function () {
                self.createOrphanUri();
            });
    };

    /**
     * Handles the selection of an orphan node: opens the narrowers dialog when the orphan has narrowers.
     * @function
     * @name onOrphanSelected
     * @memberof module:AlignmentMakeSimilars
     * @param {Object} obj - The jstree select event object (obj.node.data holds label/uri/narrowers).
     * @returns {void}
     */
    self.onOrphanSelected = function (obj) {
        var nodeData = obj.node.data;
        if (!nodeData || !nodeData.narrowers || Object.keys(nodeData.narrowers).length === 0) {
            return;
        }
        self._currentOrphanNodeId = obj.node.id;
        self._currentOrphanUri = nodeData.uri;
        self._currentOrphanLabel = nodeData.label;
        self._currentNarrowers = nodeData.narrowers;
        self.showNarrowersDialog(nodeData.uri, nodeData.label, nodeData.narrowers);
    };

    /**
     * Opens a dialog listing an orphan's narrowers as a checkbox jsTree, with two actions:
     * "create equivalent class" (owl:equivalentClass orphan->narrower into the alignment source) and
     * "create uri" (mint a new owl:Class per checked narrower in ALIGNMENT_TSF).
     * @function
     * @name showNarrowersDialog
     * @memberof module:AlignmentMakeSimilars
     * @param {string} orphanUri - The orphan source URI (subject of owl:equivalentClass; may be null).
     * @param {string} orphanLabel - The orphan label (dialog title).
     * @param {Object} orphanNarrowers - Map { narrowerUri: { label, score } }.
     * @returns {void}
     */
    self.showNarrowersDialog = function (orphanUri, orphanLabel, orphanNarrowers) {
        var dialogDivId = "Alignment_narrowersDialogDiv";
        if ($("#" + dialogDivId).length === 0) {
            $("body").append("<div id='" + dialogDivId + "'></div>");
        }
        var treeDivId = dialogDivId + "_tree";
        self._currentOrphanUri = orphanUri;
        self._currentNarrowers = orphanNarrowers;
        self._narrowersTreeDivId = treeDivId;

        var html = "<div style='margin-bottom:6px;color:#555;'>Click a narrower to select it for \"" + escapeHtmlText(orphanLabel) + "\"</div>";
        html += "<div id='" + treeDivId + "' style='max-height:400px;overflow:auto;'></div>";
        $("#" + dialogDivId).html(html);

        if ($("#" + dialogDivId).hasClass("ui-dialog-content")) {
            $("#" + dialogDivId).dialog("destroy");
        }
        $("#" + dialogDivId).dialog({
            title: "Narrowers — " + orphanLabel,
            width: 600,
            height: 480,
            modal: false,
        });

        var narrowerUris = Object.keys(orphanNarrowers);
        var jstreeData = narrowerUris.map(function (narrowerUri) {
            return {
                id: narrowerUri,
                parent: "#",
                text: escapeHtmlText(orphanNarrowers[narrowerUri].label),
                data: { uri: narrowerUri, label: orphanNarrowers[narrowerUri].label },
            };
        });
        // NOT checkable: single-selectable (like the Target source list). Clicking one narrower selects it.
        var options = {
            selectTreeNodeFn: function (event, obj) {
                self.onNarrowerSelected(obj);
            },
        };
        JstreeWidget.loadJsTree(treeDivId, jstreeData, options);
    };

    /**
     * Handles the selection of a narrower in the dialog: records it as the chosen narrower for the
     * current orphan, marks the orphan row (check mark + bold chosen narrower), and closes the dialog.
     * @function
     * @name onNarrowerSelected
     * @memberof module:AlignmentMakeSimilars
     * @param {Object} obj - The jstree select event object (obj.node.data holds the narrower uri/label).
     * @returns {void}
     */
    self.onNarrowerSelected = function (obj) {
        var narrowerUri = obj.node.data.uri;
        var narrowerLabel = obj.node.data.label;
        self._orphanSelections[self._currentOrphanNodeId] = {
            orphanUri: self._currentOrphanUri,
            orphanLabel: self._currentOrphanLabel,
            narrowerUri: narrowerUri,
            narrowerLabel: narrowerLabel,
        };
        var newText = buildOrphanNodeText(self._currentOrphanLabel, self._currentNarrowers, narrowerUri);
        var orphansTree = $("#" + self._orphansTreeDivId).jstree(true);
        if (orphansTree && orphansTree.rename_node) {
            orphansTree.rename_node(self._currentOrphanNodeId, newText);
        }
        $("#Alignment_narrowersDialogDiv").dialog("close");
    };

    /**
     * Fetches, among candidateUris, those that already exist as a subject in the given source graph.
     * Used to only create what is not yet created (idempotent inserts).
     * @function
     * @name fetchExistingSubjectUris
     * @memberof module:AlignmentMakeSimilars
     * @param {string} source - The source name whose named graph is queried.
     * @param {string[]} candidateUris - The URIs to test for existence.
     * @param {Function} callback - callback(err, existingUris).
     * @returns {void}
     */
    function fetchExistingSubjectUris(source, candidateUris, callback) {
        if (candidateUris.length === 0) {
            return callback(null, []);
        }
        var fromStr = Sparql_common.getFromStr(source, false, true);
        var valuesUris = candidateUris.map(function (uri) {
            return "<" + uri + ">";
        });
        var valuesStr = valuesUris.join(" ");
        var query = "SELECT DISTINCT ?s " + fromStr + " WHERE { VALUES ?s { " + valuesStr + " } ?s ?p ?o }";
        AlignmentUtil.execSparql(source, query, function (err, result) {
            if (err) {
                return callback(err);
            }
            var existingUris = result.results.bindings.map(function (binding) {
                return binding.s.value;
            });
            callback(null, existingUris);
        });
    }

    /**
     * Fetches, among the given (orphanUri, narrowerUri) pairs, those already linked by owl:equivalentClass
     * in the given source graph. Used to only insert new equivalentClass pairs (idempotent).
     * @function
     * @name fetchExistingEquivalentPairs
     * @memberof module:AlignmentMakeSimilars
     * @param {string} source - The alignment source name whose named graph is queried.
     * @param {Object[]} pairs - Array of { orphanUri, narrowerUri }.
     * @param {Function} callback - callback(err, existingPairKeys) where existingPairKeys[orphanUri + "|" + narrowerUri] = true.
     * @returns {void}
     */
    function fetchExistingEquivalentPairs(source, pairs, callback) {
        if (pairs.length === 0) {
            return callback(null, {});
        }
        var fromStr = Sparql_common.getFromStr(source, false, true);
        var valuesLines = pairs.map(function (pair) {
            return "(<" + pair.orphanUri + "> <" + pair.narrowerUri + ">)";
        });
        var valuesStr = valuesLines.join(" ");
        var query = "PREFIX owl: <http://www.w3.org/2002/07/owl#> SELECT ?s ?o " + fromStr +
            " WHERE { VALUES (?s ?o) { " + valuesStr + " } ?s owl:equivalentClass ?o }";
        AlignmentUtil.execSparql(source, query, function (err, result) {
            if (err) {
                return callback(err);
            }
            var existingPairKeys = {};
            result.results.bindings.forEach(function (binding) {
                var pairKey = binding.s.value + "|" + binding.o.value;
                existingPairKeys[pairKey] = true;
            });
            callback(null, existingPairKeys);
        });
    }

    /**
     * "create equivalent class": inserts <orphan> owl:equivalentClass <chosenNarrower> for every orphan
     * that has a chosen narrower, into the source chosen in "Write predicates in".
     * Idempotent: only pairs not already present in the alignment graph are inserted. Orphans without a
     * URI are skipped (cannot be a subject).
     * @function
     * @name createEquivalentClassTriples
     * @memberof module:AlignmentMakeSimilars
     * @returns {void}
     */
    self.createEquivalentClassTriples = function () {
        var nodeIds = Object.keys(self._orphanSelections || {});
        if (nodeIds.length === 0) {
            return alert("no orphan has a chosen narrower (click an orphan, then a narrower)");
        }
        var alignmentSource = AlignmentWorkflow.ALIGNMENT_SOURCE;
        if (!alignmentSource) {
            return alert("no source chosen in Write predicates in");
        }
        var candidatePairs = [];
        var missingUriCount = 0;
        nodeIds.forEach(function (nodeId) {
            var selection = self._orphanSelections[nodeId];
            if (!selection.orphanUri) {
                missingUriCount += 1;
                return;
            }
            candidatePairs.push({ orphanUri: selection.orphanUri, narrowerUri: selection.narrowerUri });
        });
        if (candidatePairs.length === 0) {
            return alert("no orphan with a URI to link (" + missingUriCount + " skipped)");
        }
        fetchExistingEquivalentPairs(alignmentSource, candidatePairs, function (err, existingPairKeys) {
            if (err) {
                return alert("Error checking existing equivalentClass: " + (err.message || err));
            }
            var triples = [];
            var alreadyExistCount = 0;
            candidatePairs.forEach(function (pair) {
                var pairKey = pair.orphanUri + "|" + pair.narrowerUri;
                if (existingPairKeys[pairKey]) {
                    alreadyExistCount += 1;
                    return;
                }
                triples.push({ subject: pair.orphanUri, predicate: OWL_EQUIVALENT_CLASS, object: pair.narrowerUri });
            });
            if (triples.length === 0) {
                return UI.message("nothing to add: all selected equivalent classes already exist in " + alignmentSource, true);
            }
            Sparql_generic.insertTriples(alignmentSource, triples, {}, function (err) {
                if (err) {
                    return alert("Error inserting equivalentClass: " + (err.message || err));
                }
                var message = triples.length + " equivalent classes created in " + alignmentSource;
                if (alreadyExistCount > 0) {
                    message += " (" + alreadyExistCount + " already existed, skipped)";
                }
                if (missingUriCount > 0) {
                    message += " (" + missingUriCount + " skipped, no orphan URI)";
                }
                UI.message(message, true);
            });
        });
    };

    /**
     * "create uri": for each SELECTED orphan, mints a new owl:Class in ALIGNMENT_TSF using the orphan's
     * own label (URI = ALIGNMENT_TSF graph + label slug, via common.getURI — same as "add resource / class"),
     * plus an rdfs:label triple and an rdfs:subClassOf owl:Thing triple. Idempotent: only orphans whose URI
     * does not yet exist are created. The newly-created URIs are then indexed into ElasticSearch.
     * @function
     * @name createOrphanUri
     * @memberof module:AlignmentMakeSimilars
     * @returns {void}
     */
    self.createOrphanUri = function () {
        var orphansTree = $("#" + self._orphansTreeDivId).jstree(true);
        var selectedIds = [];
        if (orphansTree && orphansTree.get_selected) {
            selectedIds = orphansTree.get_selected();
        }
        if (selectedIds.length === 0) {
            return alert("no orphan selected (click an orphan first)");
        }
        if (!Config.sources[ALIGNMENT_TSF_SOURCE]) {
            return alert("source '" + ALIGNMENT_TSF_SOURCE + "' is not configured on this instance");
        }
        var candidates = selectedIds.map(function (nodeId) {
            var node = orphansTree.get_node(nodeId);
            var orphanLabel = node.data.label;
            var newUri = common.getURI(orphanLabel, ALIGNMENT_TSF_SOURCE, "fromLabel");
            return { uri: newUri, label: orphanLabel };
        });
        var candidateUris = candidates.map(function (candidate) {
            return candidate.uri;
        });
        fetchExistingSubjectUris(ALIGNMENT_TSF_SOURCE, candidateUris, function (err, existingUris) {
            if (err) {
                return alert("Error checking existing URIs: " + (err.message || err));
            }
            var triples = [];
            var createdUris = [];
            var alreadyExistCount = 0;
            candidates.forEach(function (candidate) {
                if (existingUris.indexOf(candidate.uri) !== -1) {
                    alreadyExistCount += 1;
                    return;
                }
                triples.push({ subject: candidate.uri, predicate: "rdf:type", object: "owl:Class" });
                triples.push({ subject: candidate.uri, predicate: "rdfs:label", object: Sparql_common.formatStringForTriple(candidate.label) });
                triples.push({ subject: candidate.uri, predicate: "rdfs:subClassOf", object: "owl:Thing" });
                createdUris.push(candidate.uri);
            });
            if (triples.length === 0) {
                return UI.message("nothing to add: selected orphan(s) already created in " + ALIGNMENT_TSF_SOURCE, true);
            }
            Sparql_generic.insertTriples(ALIGNMENT_TSF_SOURCE, triples, {}, function (err) {
                if (err) {
                    return alert("Error creating TSF class: " + (err.message || err));
                }
                SearchUtil.generateElasticIndex(ALIGNMENT_TSF_SOURCE, { ids: createdUris }, function (err) {
                    if (err) {
                        return alert("Classes created but indexing failed: " + (err.message || err));
                    }
                    var message = createdUris.length + " class(es) created and indexed in " + ALIGNMENT_TSF_SOURCE;
                    if (alreadyExistCount > 0) {
                        message += " (" + alreadyExistCount + " already existed, skipped)";
                    }
                    UI.message(message, true);
                });
            });
        });
    };

    return self;
})();

export default AlignmentMakeSimilars;
window.AlignmentMakeSimilar = AlignmentMakeSimilars;
