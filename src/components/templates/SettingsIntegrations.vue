<template>
  <div class="px-10 pb-20 text-left" >
    <div class="flex items-center mt-5 integrations">
      <a href="#" class="inline-block w-48" @click.prevent="connectJira"> 
        <img src="../../assets/jira-software-blue.svg" class="w-full h-full" />
      </a>
      <a href="#" class="inline-block w-48 ml-5" @click.prevent="connectJira"> 
        <button class="px-2 py-2 text-white bg-blue-600 rounded-md focus:outline-none hover:bg-opacity-75"> {{
          state.jiraText
        }} </button>
      </a>
    </div>
    <div class="flex items-center mt-5 integrations">
      <a :href="connectGithub" class="inline-block w-48"> 
        <icon-github-logo class="text-4xl"/>
      </a>
      <a :href="connectGithub" class="inline-block w-48 ml-5"> 
        <button class="px-2 py-2 text-white bg-gray-600 rounded-md focus:outline-none hover:bg-opacity-75"> {{
          state.githubText
        }} </button>
      </a>
    </div>
    <div class="flex items-center mt-5 integrations" @click.prevent="handleGoogleConnect">
      <a href="javascript;;" class="inline-block w-48"> 
        Google
      </a>
      <a href="javascript;;" class="inline-block w-48 ml-5"> 
        <button class="px-2 py-2 text-white bg-gray-600 rounded-md focus:outline-none hover:bg-opacity-75"> 
          {{ state.googleText}} 
        </button>
      </a>
    </div>
  </div>
</template>


<script setup lang="ts">
import { computed, onUnmounted, reactive } from "vue"
import { ElNotification } from "element-plus"
import { firebaseState, functions } from "@/plugins/useFirebase"
import IconGithubLogo from "../atoms/icons/IconGithubLogo.vue"
import { useCollection } from "@/plugins/firebase/useCollection"
import { connectGoogle } from "../../domain/integrations/google";

const state = reactive({
  integrations: [],
  hasGithub: computed(() => {
    return state.integrations.find(integration => integration.service === 'github')
  }),
  hasJira: computed(() => {
    return state.integrations.find(integration => integration.service === 'jira')
  }),
  githubText: computed(() => {
    return state.hasGithub ? 'Disconnect from Github' : 'Connect with Github'
  }),
  jiraText: computed(() => {
    return state.hasJira ? 'Disconnect from Jira' : 'Connect with Jira'
  }),
  googleText: computed(() => {
    return state.hasJira ? 'Disconnect from Google' : 'Connect with Google'
  }),
})

const connectJira = async () => {
  if (state.hasJira) return;
  try {
    const { data } = await functions.httpsCallable('createOauthState')({ service: 'jira' });
    location.href = `https://auth.atlassian.com/authorize?audience=api.atlassian.com&client_id=umMvvT2NxqxNEnjWMlQ6EnudUiK0jnym&scope=offline_access%20read%3Ajira-user%20read%3Ajira-work%20write%3Ajira-work&redirect_uri=https%3A%2F%2Fzenboards.web.app%2Foauth2%2Fconnect%2Fjira&state=${data.state}&response_type=code&prompt=consent`;
  } catch (err) {
    ElNotification({ type: 'error', title: 'Could not connect to Jira', message: err?.message });
  }
}

const connectGithub = computed(() => {
  if (state.hasGithub) return '#';
  const userBound = firebaseState.user.uid;
  const redirectUri = encodeURIComponent(`${window.location.origin}/oauth2/connect/github`);
  return `https://github.com/login/oauth/authorize?client_id=3c21758f1ac3d14ea284&redirect_uri=${redirectUri}&scope=user,repo&state=${userBound}`;
})

const handleGoogleConnect = () => {
  connectGoogle((credentials) => {
    functions.httpsCallable('requestAccess')({
      userId: firebaseState.user.uid,
      ...credentials,
      service: 'google'
    })
  })
}


const { getAll } = useCollection();

let connectionsRef = getAll("connections").onSnapshot(snap => {
  const list = [];
  snap.forEach((connection) => {
    list.push({ uid: connection.id, ...connection.data() });
  });
  state.integrations = list;
});

onUnmounted(() => {
  connectionsRef()
})
</script>
../../plugins/firebase/useCollection