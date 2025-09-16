let ws = null;
let userId = null;
let inQueue = false;

// Generate unique user ID
function generateUserId() {
    return 'user_' + Math.random().toString(36).substr(2, 9);
}

// DOM elements
const joinBtn = document.getElementById('join-btn');
const leaveBtn = document.getElementById('leave-btn');
const userNameInput = document.getElementById('user-name');
const peopleAheadInput = document.getElementById('people-ahead');
const queueLengthSpan = document.getElementById('queue-length');
const meanWaitTimeSpan = document.getElementById('mean-wait-time');
const totalCompletedSpan = document.getElementById('total-completed');
const queueList = document.getElementById('queue-list');
const historyList = document.getElementById('history-list');
const graphBars = document.getElementById('graph-bars');
const graphLabels = document.getElementById('graph-labels');

// Initialize
userId = generateUserId();

// Load queue status from localStorage
function loadQueueStatus() {
    const savedStatus = localStorage.getItem('queueStatus');
    const savedUserId = localStorage.getItem('userId');
    
    if (savedStatus && savedUserId) {
        const status = JSON.parse(savedStatus);
        userId = savedUserId;
        inQueue = status.inQueue;
        
        if (inQueue) {
            userNameInput.value = status.name || '';
            peopleAheadInput.value = status.peopleAhead || '0';
            updateUIForQueueStatus(true);
        }
    }
}

// Save queue status to localStorage
function saveQueueStatus() {
    const status = {
        inQueue: inQueue,
        name: userNameInput.value,
        peopleAhead: peopleAheadInput.value
    };
    localStorage.setItem('queueStatus', JSON.stringify(status));
    localStorage.setItem('userId', userId);
}

// Update UI based on queue status
function updateUIForQueueStatus(inQueueStatus) {
    if (inQueueStatus) {
        joinBtn.style.display = 'none';
        leaveBtn.style.display = 'inline-block';
        leaveBtn.disabled = false;
        userNameInput.disabled = true;
        peopleAheadInput.disabled = true;
    } else {
        joinBtn.style.display = 'inline-block';
        joinBtn.disabled = false;
        leaveBtn.style.display = 'none';
        userNameInput.disabled = false;
        peopleAheadInput.disabled = false;
    }
}

// Load status on page load
loadQueueStatus();

// WebSocket connection
function connectWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    
    ws = new WebSocket(wsUrl);
    
    ws.onopen = function(event) {
        console.log('WebSocket connected');
        // Request initial stats
        sendMessage('get_stats', {});
    };
    
    ws.onmessage = function(event) {
        const message = JSON.parse(event.data);
        console.log('Received message:', message);
        if (message.type === 'queue_updated') {
            console.log('Updating display with data:', message.data);
            updateDisplay(message.data);
        }
    };
    
    ws.onclose = function(event) {
        console.log('WebSocket disconnected');
        // Attempt to reconnect after 3 seconds
        setTimeout(connectWebSocket, 3000);
    };
    
    ws.onerror = function(error) {
        console.error('WebSocket error:', error);
    };
}

// Send message via WebSocket
function sendMessage(type, data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
            type: type,
            data: data
        }));
    }
}

// Event listeners
joinBtn.addEventListener('click', joinQueue);
leaveBtn.addEventListener('click', leaveQueue);

// Connect WebSocket
connectWebSocket();

function joinQueue() {
    if (inQueue) return;
    
    const name = userNameInput.value.trim() || 'Anonymous';
    const peopleAhead = parseInt(peopleAheadInput.value) || 0;
    
    console.log(`Joining queue: ${name}, ${peopleAhead} people ahead`);
    
    sendMessage('join_queue', {
        user_id: userId,
        name: name,
        people_ahead: peopleAhead
    });
    
    inQueue = true;
    updateUIForQueueStatus(true);
    saveQueueStatus();
}

function leaveQueue() {
    if (!inQueue) return;
    
    console.log(`Leaving queue: ${userId}`);
    
    sendMessage('leave_queue', {
        user_id: userId
    });
    
    inQueue = false;
    updateUIForQueueStatus(false);
    
    // Clear form and localStorage
    userNameInput.value = '';
    peopleAheadInput.value = '0';
    localStorage.removeItem('queueStatus');
    localStorage.removeItem('userId');
}

function updateDisplay(data) {
    // Update stats
    queueLengthSpan.textContent = data.queue_length;
    meanWaitTimeSpan.textContent = data.mean_wait_time;
    totalCompletedSpan.textContent = data.total_completed;
    
    // Update queue list
    queueList.innerHTML = '';
    
    if (data.current_queue.length === 0) {
        queueList.innerHTML = '<p>No one in queue</p>';
    } else {
        data.current_queue.forEach(person => {
            const queueItem = document.createElement('div');
            queueItem.className = 'queue-item';
            
            const waitTime = Math.round(person.wait_time);
            const peopleAhead = person.people_ahead > 0 ? ` (${person.people_ahead} vorher)` : '';
            
            queueItem.innerHTML = `
                <div class="queue-item-name">${person.name}${peopleAhead}</div>
                <div class="queue-item-info">Waiting ${waitTime}s</div>
            `;
            
            queueList.appendChild(queueItem);
        });
    }
    
    // Update history list
    historyList.innerHTML = '';
    
    console.log('Updating history with data:', data.wait_history);
    
    if (data.wait_history && data.wait_history.length === 0) {
        console.log('No history entries found');
        historyList.innerHTML = '<p>No completed waits yet</p>';
    } else if (data.wait_history) {
        console.log(`Displaying ${data.wait_history.length} history entries`);
        data.wait_history.forEach(entry => {
            console.log('Processing history entry:', entry);
            const historyItem = document.createElement('div');
            historyItem.className = 'history-item';
            
            const peopleAhead = entry.people_ahead > 0 ? ` (${entry.people_ahead} vorher)` : '';
            
            historyItem.innerHTML = `
                <div>
                    <div class="history-item-name">${entry.name}${peopleAhead}</div>
                    <div class="history-item-info">Completed at ${entry.completed_at_formatted}</div>
                </div>
                <div class="history-item-time">${entry.wait_time}s</div>
            `;
            
            historyList.appendChild(historyItem);
        });
    } else {
        console.log('No wait_history property in data');
        historyList.innerHTML = '<p>No completed waits yet</p>';
    }
    
    // Update graph
    updateGraph(data.wait_history || []);
}

function updateGraph(waitHistory) {
    // Take last 10 entries for the graph (reverse to show chronological order)
    const graphData = waitHistory.slice(0, 10).reverse();
    
    graphBars.innerHTML = '';
    graphLabels.innerHTML = '';
    
    if (graphData.length === 0) {
        graphBars.innerHTML = '<div class="graph-empty">No wait data to display</div>';
        return;
    }
    
    // Create SVG container
    const svgContainer = document.createElement('div');
    svgContainer.className = 'graph-line';
    
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    
    // Find max wait time for scaling
    const maxWaitTime = Math.max(...graphData.map(entry => entry.wait_time));
    const minWaitTime = Math.min(...graphData.map(entry => entry.wait_time));
    const waitTimeRange = maxWaitTime - minWaitTime || 1; // Avoid division by zero
    
    // Create points and path
    let pathData = '';
    const points = [];
    
    graphData.forEach((entry, index) => {
        const x = (index / (graphData.length - 1)) * 100;
        const y = 100 - ((entry.wait_time - minWaitTime) / waitTimeRange) * 80 - 10; // 10% padding
        
        points.push({ x, y, entry });
        
        if (index === 0) {
            pathData += `M ${x} ${y}`;
        } else {
            pathData += ` L ${x} ${y}`;
        }
    });
    
    // Add line path
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathData);
    path.setAttribute('class', 'graph-line-path');
    svg.appendChild(path);
    
    // Add points
    points.forEach(point => {
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', point.x);
        circle.setAttribute('cy', point.y);
        circle.setAttribute('class', 'graph-point');
        circle.setAttribute('title', `${point.entry.name} - ${point.entry.wait_time}s at ${point.entry.completed_at_formatted}`);
        svg.appendChild(circle);
    });
    
    svgContainer.appendChild(svg);
    graphBars.appendChild(svgContainer);
    
    // Create timestamp labels (first and last only)
    if (graphData.length > 0) {
        const firstLabel = document.createElement('div');
        firstLabel.className = 'graph-label';
        firstLabel.textContent = graphData[0].completed_at_formatted;
        firstLabel.style.textAlign = 'left';
        
        const lastLabel = document.createElement('div');
        lastLabel.className = 'graph-label';
        lastLabel.textContent = graphData[graphData.length - 1].completed_at_formatted;
        lastLabel.style.textAlign = 'right';
        
        graphLabels.appendChild(firstLabel);
        if (graphData.length > 1) {
            graphLabels.appendChild(lastLabel);
        }
    }
}

// Update wait times every second
setInterval(() => {
    sendMessage('get_stats', {});
}, 1000);
