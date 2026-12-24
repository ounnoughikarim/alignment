import AlignmentMakeSimilars from "./makeSimilars.js";
import AlignmentWorkflow from "./alignWorkflow.js";


var Alignment = (function () {
    var self = {};

    // the source to align is the one MainController keeps across tools
    self.toolParams = { useSource: true };
    self.defaultLateralPanelWidth = "435px";
    self.resultsDialogWidthRatio = 0.9;
    self.resultsDialogHeightRatio = 0.85;
    // a target outside Defaults is aligned in SKOS: skos matches instead of equivalentClass
    self.skosModeSuffix = " (skos mode)";

    self.onLoaded = function () {
        UI.initMenuBar(self.loadSource);
    };

    self.unload = function () {
        $("#lateralPanelDiv").css("width", self.defaultLateralPanelWidth).show();
        self.destroyResultsDialog();
    };

    // one panel: the lateral panel gives its width to the graph div
    self.loadSource = function () {
        self.currentSource = MainController.currentSource;
        self.currentTargetSource = null;
        self.currentAlignmentSource = null;
        self.destroyResultsDialog();
        $("#rightControlPanelDiv").hide();
        $("#lateralPanelDiv").css("width", "0px").hide();
        UI.resetWindowSize();
        $("#graphDiv").load("/plugins/alignment/html/centralPanel.html", function (_responseText, loadStatus, request) {
            if (loadStatus == "error") {
                return MainController.errorAlert(request);
            }
            // same color as the source chip of the top bar
            $("#Alignment_sourceNameDiv").text(self.currentSource).css("color", Lineage_whiteboard.getSourceColor(self.currentSource));
            self.loadTargetSourcesTree();
            self.loadAlignmentSourcesTree();
            AlignmentMakeSimilars.loadSource(self.currentSource);
        });
    };

    // jQuery UI moves a dialog div to the body: the one of a previous load would stay there
    self.destroyResultsDialog = function () {
        var resultsDialog = $("#Alignment_resultsDialogDiv");
        if (resultsDialog.dialog("instance")) {
            resultsDialog.dialog("destroy");
        }
        resultsDialog.remove();
    };

    // results of a previous target or alignment source would stay on screen and remain savable
    self.clearResults = function () {
        AlignmentWorkflow.resetDisplay();
        var resultsDialog = $("#Alignment_resultsDialogDiv");
        if (resultsDialog.dialog("instance")) {
            resultsDialog.dialog("close");
        }
    };

    self.openResultsDialog = function (fromSource, targetSource) {
        $("#Alignment_resultsDialogDiv").dialog({
            title: fromSource + " -> " + targetSource,
            width: Math.floor(window.innerWidth * self.resultsDialogWidthRatio),
            height: Math.floor(window.innerHeight * self.resultsDialogHeightRatio),
        });
    };

    self.targetSourcesTreeDivId = "Alignment_targetContainersDiv";
    self.alignmentSourcesTreeDivId = "Alignment_alignmentSourcesTreeDiv";
    // a Defaults target keeps its alignment triples out of the reference, in this source when it exists
    self.defaultAlignmentSourceByTarget = { UNSPSC: "ALIGNMENT_UNSPSC", ECLASS: "ALIGNMENT_ECLASS" };
    self.defaultTargetSources = Object.keys(self.defaultAlignmentSourceByTarget);
    self.defaultTargetsFolderId = "Alignment_defaultTargets";
    self.jstreeSearchOptions = { case_insensitive: true, fuzzy: false, show_only_matches: true };

    // the default targets in their own folder, then the source selector tree without them
    self.loadTargetSourcesTree = function () {
        var jstreeData = [{ id: self.defaultTargetsFolderId, text: "Defaults", parent: "#", type: "Folder" }];
        var availableDefaultTargets = self.defaultTargetSources.filter(function (targetSource) {
            return Config.sources[targetSource];
        });
        availableDefaultTargets.forEach(function (targetSource) {
            jstreeData.push({
                id: targetSource,
                text: targetSource,
                parent: self.defaultTargetsFolderId,
                data: { type: "source", id: targetSource, label: targetSource },
            });
        });
        var allSourceLabels = Object.keys(Config.sources);
        var otherSourceLabels = allSourceLabels.filter(function (sourceLabel) {
            return self.defaultTargetSources.indexOf(sourceLabel) < 0 && sourceLabel != self.currentSource;
        });
        // undefined when the profile allows no schema
        var otherSourcesJstreeData = SourceSelectorWidget.getSourcesJstreeData(["OWL"], otherSourceLabels) || [];
        otherSourcesJstreeData.forEach(function (node) {
            if (node.data && node.data.type == "source") {
                node.text += self.skosModeSuffix;
            }
        });
        jstreeData = jstreeData.concat(otherSourcesJstreeData);
        var jstreeOptions = {
            selectTreeNodeFn: self.selectTargetSourceTreeNodeFn,
            searchPlugin: self.jstreeSearchOptions,
        };
        JstreeWidget.loadJsTree(self.targetSourcesTreeDivId, jstreeData, jstreeOptions, function () {
            $("#" + self.targetSourcesTreeDivId).jstree(true).open_node(self.defaultTargetsFolderId);
        });
    };

    // only the sources the user can write into, the aligned source included
    self.loadAlignmentSourcesTree = function () {
        var allSourceLabels = Object.keys(Config.sources);
        var editableSourceLabels = allSourceLabels.filter(function (sourceLabel) {
            return Lineage_sources.isSourceEditableForUser(sourceLabel);
        });
        // undefined when the profile allows no schema
        var jstreeData = SourceSelectorWidget.getSourcesJstreeData(["OWL"], editableSourceLabels) || [];
        var jstreeOptions = {
            selectTreeNodeFn: self.selectAlignmentSourceTreeNodeFn,
            searchPlugin: self.jstreeSearchOptions,
        };
        JstreeWidget.loadJsTree(self.alignmentSourcesTreeDivId, jstreeData, jstreeOptions);
    };

    self.searchJstree = function (jstreeDivId, searchInputId) {
        var searchedText = $("#" + searchInputId).val();
        $("#" + jstreeDivId).jstree(true).search(searchedText);
    };

    // jstree deselects all on click: a folder opens and the picked source gets its selection back
    self.toggleFolderNode = function (sourcesTree, node, pickedSource) {
        var isFolderNode = !node.data || node.data.type != "source";
        if (isFolderNode) {
            sourcesTree.toggle_node(node.id);
            self.selectOnlyNode(sourcesTree, pickedSource);
        }
        return isFolderNode;
    };

    // select_node fires the select event again, even with supress_event: is_selected stops the loop
    self.selectOnlyNode = function (sourcesTree, nodeId) {
        var selectedNodeIds = sourcesTree.get_selected();
        selectedNodeIds.forEach(function (selectedNodeId) {
            if (selectedNodeId != nodeId) {
                sourcesTree.deselect_node(selectedNodeId);
            }
        });
        if (nodeId && !sourcesTree.is_selected(nodeId)) {
            sourcesTree.select_node(nodeId);
        }
    };

    /**
     * Keeps the target tree single selection, so listSimilars always reads one and only one target.
     * @function
     * @name selectTargetSourceTreeNodeFn
     * @memberof module:Alignment
     * @param {Object} evt - jstree select event.
     * @param {Object} obj - jstree selection object holding the selected node.
     * @returns {void}
     */
    self.selectTargetSourceTreeNodeFn = function (evt, obj) {
        var targetSourcesTree = $("#" + self.targetSourcesTreeDivId).jstree(true);
        var isFolderNode = self.toggleFolderNode(targetSourcesTree, obj.node, self.currentTargetSource);
        if (isFolderNode) {
            return;
        }
        self.selectOnlyNode(targetSourcesTree, obj.node.id);
        if (self.currentTargetSource == obj.node.id) {
            return;
        }
        self.clearResults();
        self.currentTargetSource = obj.node.id;
        $("#Alignment_targetNameDiv").text(obj.node.id).css("color", Lineage_whiteboard.getSourceColor(obj.node.id));
        var defaultAlignmentSource = self.defaultAlignmentSourceByTarget[obj.node.id];
        if (!Config.sources[defaultAlignmentSource]) {
            defaultAlignmentSource = obj.node.id;
        }
        self.setAlignmentSource(defaultAlignmentSource);
        $("#Alignment_alignmentSourceFrameDiv").show();
    };

    self.selectAlignmentSourceTreeNodeFn = function (evt, obj) {
        var alignmentSourcesTree = $("#" + self.alignmentSourcesTreeDivId).jstree(true);
        var isFolderNode = self.toggleFolderNode(alignmentSourcesTree, obj.node, self.currentAlignmentSource);
        if (isFolderNode) {
            return;
        }
        if (self.currentAlignmentSource == obj.node.id) {
            return;
        }
        self.clearResults();
        self.setAlignmentSource(obj.node.id);
    };

    /**
     * Shows the source receiving the alignment triples, the one listSimilars hands to the bot.
     * Called once a target is chosen, the frame staying hidden before.
     * @param {string} pickedSource - The default of the target, or a source clicked in the tree.
     * @returns {void}
     */
    self.setAlignmentSource = function (pickedSource) {
        var alignmentSource = null;
        var alignmentSourceColor = "";
        var alignmentSourceWarning = "";
        if (Lineage_sources.isSourceEditableForUser(pickedSource)) {
            alignmentSource = pickedSource;
            alignmentSourceColor = Lineage_whiteboard.getSourceColor(pickedSource);
        } else {
            alignmentSourceWarning = pickedSource + " is read only: choose where to save the triples";
        }
        self.currentAlignmentSource = alignmentSource;
        var alignmentSourcesTree = $("#" + self.alignmentSourcesTreeDivId).jstree(true);
        self.selectOnlyNode(alignmentSourcesTree, alignmentSource);
        $("#Alignment_alignmentSourceDiv").text(alignmentSource || "").css("color", alignmentSourceColor);
        $("#Alignment_alignmentSourceWarningDiv").text(alignmentSourceWarning);
        // the source comes with the tool and the target is set: the alignment source is the last choice
        $("#Alignment_listSimilarsButton").toggle(Boolean(alignmentSource));
    };

    self.showDialog = function (mainSource) {
        /*   self.loadWhiteboardContent(function (err, result) {
            if (err) {
                return MainController.errorAlert(err)
            }*/
        $("#mainDialogDiv").load("modules/tools/alignment/html/alignmentDialog.html", function () {
            UI.openDialog("mainDialogDiv", { title: "Alignment" });
            UI.clampAndCenterDialog("mainDialogDiv");
            self.init(mainSource);
        });
        //   })
    };

    self.init = function (mainSource) {
        $("#Alignment_rightPanelTabs").tabs({
            activate: function (event, ui) {
                $(".nodeInfosWidget_tabDiv").removeClass("nodesInfos-selectedTab");

                setTimeout(function () {
                    $("[aria-selected='true']").addClass("nodesInfos-selectedTab");
                }, 100);
            },
        });
        self.currentSearchResult = null;
        var currentHit = null;
        $("#Alignment_searchAllSourcesTermInput").keypress(function (e) {
            if (e.which == 13) {
                var term = $("#Alignment_searchAllSourcesTermInput").val();
                var exactMatch = $("#Alignment_exactMatchCBX").prop("checked");
                var mode = "fuzzyMatch";
                if (exactMatch) {
                    mode = "exactMatch";
                }
                var options = {
                    parentlabels: true,
                    skosLabels: true,
                    fields: ["label", "skoslabels"], // "parents.keyword", "parent.keyword", "id.keyword"]
                };
                if (!term || term == "") {
                    return alert(" enter a word ");
                }
                var sources = null;
                var title = "";
                if (mainSource) {
                    sources = [mainSource];
                    title = mainSource;
                    sources = sources.concat(Config.sources[mainSource].imports);
                } else if (Lineage_sources.loadedSources) {
                    title = Lineage_sources.activeSource;
                    sources = Object.keys(Lineage_sources.loadedSources);
                }

                UI.setDialogTitle("#mainDialogDiv", title);
                if (mode == "fuzzyMatch" && !term.endsWith("*")) {
                    term += "*";
                }
                SearchUtil.getSimilarLabelsInSources(null, sources, [term], null, mode, options, function (_err, result) {
                    if (_err) {
                        return MainController.errorAlert(err.responseText);
                    }
                    self.currentSearchResult = result[0].matches;
                    self.currentSearchResult.parentIdsLabelsMap = result.parentIdsLabelsMap;

                    var html = "<ul>";

                    var array = Object.keys(self.currentSearchResult);
                    array.sort(function (a, b) {
                        return self.currentSearchResult[b].length - self.currentSearchResult[a].length;
                    });
                    array.forEach(function (index) {
                        // for (var index in self.currentSearchResult) {
                        if (index != "parentIdsLabelsMap") {
                            html +=
                                '<li  class= "Alignment_searchList" id=\'' +
                                index +
                                "' onclick='Alignment.listIndexHits(\"" +
                                index +
                                "\")'>" +
                                index +
                                " : " +
                                self.currentSearchResult[index].length +
                                "</li>";
                        }
                    });
                    html += "</ul>";
                    $("#Alignment_searchListDiv").html(html);
                    $("#Alignment_indexHitsDiv").html("");
                    $("#Alignment_hitDetailsDiv").html("");

                    Alignment.listIndexHits(self.currentSource)
                });
            }
        });
    };

    self.encodeUriForHtmlId = function (uri) {
        var str = btoa(uri).replace(/=/g, "");
        return str;
    };

    self.listIndexHits = function (index) {
        var html = "<ul>";
        var distinctIds = {};
        $(".Alignment_searchList").removeClass("selectedItem");
        $("#" + index).addClass("selectedItem");

        self.currentSearchResult[index].sort(function (a, b) {
            if (a.label > b.label) {
                return 1;
            }
            if (a.label < b.label) {
                return -1;
            }
            return 0;
        });

        self.currentSearchResult[index].forEach(function (hit) {
            if (!distinctIds[hit.id]) {
                distinctIds[hit.id] = 1;

                html += '<li   class="Alignment_indexList" id=\'' + self.encodeUriForHtmlId(hit.id) + "' onclick='Alignment.showHitDetails(\"" + index + "|" + hit.id + "\")'>" + hit.label + "</li>";
            }
        });
        html += "</ul>";
        $("#Alignment_indexHitsDiv").html(html);
        $("#Alignment_hitDetailsDiv").html("");
    };
    self.showHitDetails = function (hitKey) {
        var array = hitKey.split("|");
        var hit = null;
        var index = array[0];
        var hitId = array[1];

        self.currentSearchResult[index].forEach(function (item) {
            if (item.id == hitId) {
                hit = JSON.parse(JSON.stringify(item));
            }
        });
        if (!hit) {
            return console.log("no hit");
        }

        var node = { data: { id: hit.id } };
        NodeInfosWidget.showNodeInfos(hit.source, node, "Alignment_hitDetailsDiv", {
            hideModifyButtons: true,
            noDialog: true,
        });
        self.showHitGraph(hit);
    };

    self.showHitGraph = function (hit, options) {
        if (!options) {
            options = {};
        }
        var triples = [];
        SubGraph.instantiateSubGraphTriples(hit.source, hit.id, { nonUnique: true }, function (err, result) {
            if (err) {
                return MainController.errorAlert(err);
            }
            triples = result.triples;
            SubGraph.instantiateSubGraphTriples(
                hit.source,
                hit.id,
                {
                    nonUnique: true,
                    inverseRestrictions: true,
                },
                function (err, result2) {
                    result2.triples.forEach(function (item) {
                        // item.isInverse = true
                        triples.push({
                            subject: item.object,
                            predicate: item.predicate,
                            object: item.subject,
                            isInverse: true,
                        });
                    });

                    //  triples = triples.concat(result2.triples)

                    self.getSubGraphHierarchicalVisjsData(triples, hit.id, hit.source, options, function (err, visjsData) {
                        if (visjsData.nodes.length == 0) {
                            UI.message("no data for " + hit.label);
                        }

                        if (options.addToLevel) {
                            self.visjsGraph.data.nodes.update(visjsData.nodes);
                            self.visjsGraph.data.edges.update(visjsData.edges);
                            Lineage_decoration.decorateByUpperOntologyByClass(visjsData.nodes, self.visjsGraph);
                            return;
                        }
                        var options2 = {
                            keepNodePositionOnDrag: true,
                            layoutHierarchical: {
                                direction: "LR",
                                nodeSpacing: 60,
                                levelSeparation: 300,
                            },
                            physics: {
                                enabled: true,
                            },

                            visjsOptions: {
                                edges: {
                                    //  smooth: false,
                                    smooth: {
                                        type: "cubicBezier",
                                        // type: "diagonalCross",
                                        forceDirection: "horizontal",
                                        roundness: 0.4,
                                    },
                                },
                            },
                        };
                        options2.onclickFn = self.graphActions.onVisjsGraphClick;
                        options2.onRightClickFn = self.graphActions.showGraphPopupMenu;

                        self.visjsGraph = new VisjsGraphClass(options.graphDiv || "Alignment_graphDiv", visjsData, options2);
                        self.visjsGraph.draw(function () {
                            Lineage_decoration.decorateByUpperOntologyByClass(visjsData.nodes, self.visjsGraph);
                        });
                    });
                },
            );
        });

        self.getSubGraphHierarchicalVisjsData = function (data, rootNodeId, source, options, callback) {
            var visjsData = { nodes: [], edges: [] };
            var uniqueIds = {};
            var edgesMap = {};
            var edgesToMap = {};
            var nodesMap = {};
            var existingNodes = {};

            data.forEach(function (item) {
                if (!nodesMap[item.subject]) {
                    nodesMap[item.subject] = [];
                }
                nodesMap[item.subject].push(item);
                if (!edgesMap[item.predicate]) {
                    edgesMap[item.predicate] = 1;
                }
            });

            var allUris = Object.keys(nodesMap).concat(Object.keys(edgesMap));
            Sparql_OWL.getUrisLabelsMap(source, allUris, function (err, labelsMap) {
                var newNodes = [];
                var newEdges = [];

                function addVisjsNode(nodeId, level) {
                    var label = labelsMap[nodeId] || Sparql_common.getLabelFromURI(nodeId);
                    newNodes.push({
                        id: nodeId,
                        label: label,
                        shape: "dot",
                        level: level,
                        data: {
                            id: nodeId,
                            label: label,
                        },
                        size: 8,
                    });
                }

                function recurse(nodeId, level) {
                    if (!nodesMap[nodeId]) {
                        return;
                    }

                    if (!existingNodes[nodeId]) {
                        existingNodes[nodeId] = 1;

                        addVisjsNode(nodeId, level);

                        nodesMap[nodeId].forEach(function (item) {
                            if (!item.object.startsWith("http")) {
                                return;
                            }

                            var direction = "to";
                            if (item.isInverse) {
                                direction = "from";
                            }

                            if (item.predicate != "rdf:type") {
                                var label = labelsMap[item.predicate] || Sparql_common.getLabelFromURI(item.predicate);

                                newEdges.push({
                                    from: item.subject,
                                    to: item.object,
                                    label: label,
                                    font: { align: "middle" },
                                    arrows: direction,
                                });
                            }

                            if (!existingNodes[item.object]) {
                                existingNodes[item.object] = 1;
                                var nodeLevel = item.isInverse ? level - 1 : level + 1;
                                addVisjsNode(item.object, nodeLevel);
                                recurse(item.object, level + 1);
                            }
                        });
                    }
                }

                recurse(rootNodeId, options.addToLevel || 1);
                var visjsData = { nodes: newNodes, edges: newEdges };
                callback(null, visjsData);
            });
        };

        self.exportPDF = function () {};
    };

    self.showHitDetailsOutsideSearch = function (hitKey) {
        var array = hitKey.split("|");
        var hit = null;
        var index = array[0];
        var hitId = array[1];

        self.currentSearchResult[index].forEach(function (item) {
            if (item.id == hitId) {
                hit = JSON.parse(JSON.stringify(item));
            }
        });
        if (hit) {
            return self.showHitGraph(hit);
        }
        var sources = [index];
        sources = sources.concat(Config.sources[index].imports);

        var options = {
            parentlabels: true,
            fields: ["id.keyword"],
        };
        var term = hitId;
        var mode = "exactMatch";
        SearchUtil.getSimilarLabelsInSources(null, sources, [term], null, mode, options, function (_err, result) {
            if (result && result.length > 0) {
                var matches = result[0].matches;
                if (Object.keys(matches).length == 0) {
                    return UI.message("no data for " + hitId);
                }
                var matchedSource = Object.keys(matches)[0];
                hit = matches[matchedSource][0];
                self.currentSearchResult[matchedSource].push(hit);
                return self.showHitGraph(hit);
            }
        });
    };

    self.graphActions = {
        onVisjsGraphClick: function (node, point, options) {
            if (options.ctrlKey) {
                if (node.data.id && node.data.source) {
                    //var hitKey = node.data.source + "|" + node.data.id;
                    //self.showHitDetailsOutsideSearch(hitKey);
                    Alignment.showHitGraph({ source: node.data.source, id: node.data.id });
                }
            } else {
                Alignment.showHitGraph({ source: node.data.source, id: node.data.id }, { addToLevel: node.level });
                // NodeInfosWidget.showNodeInfos(node.data.source, node, "smallDialogDiv", {});
            }
        },
        showGraphPopupMenu: function (node, point, event) {
            return;
            self.setGraphPopupMenus(node, event);
            point = {};
            point.x = event.x;
            point.y = event.y;
            //end
            PopupMenuWidget.showPopup(point, "popupMenuWidgetDiv");
        },
    };

    self.listSimilars=function(){
        AlignmentMakeSimilars.listSimilars()
    }

     self.test=function(){
        AlignmentMakeSimilars.test()
    }

    /**
     * Ensures the jstree default theme stylesheet is available even when the main app loads it from a
     * blocked external CDN (offline / CDN-restricted deployments): injects a local copy served by this
     * plugin. Idempotent. This is what makes the jstree checkboxes (validation / AI steps) render.
     * @function
     * @name ensureJstreeTheme
     * @memberof module:Alignment
     * @returns {void}
     */
    self.ensureJstreeTheme = function () {
        var linkId = "Alignment_jstreeThemeCss";
        if (document.getElementById(linkId)) {
            return;
        }
        var link = document.createElement("link");
        link.id = linkId;
        link.rel = "stylesheet";
        link.href = "/plugins/alignment/vendor/jstree/themes/default/style.min.css";
        document.head.appendChild(link);
    };
    self.ensureJstreeTheme();

    return self;
})();
export default Alignment;
window.Alignment = Alignment;
